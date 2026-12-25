# tepna-capture — nightcheck.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The morning check for one capture night — nine criteria, nine `tepna.verdict/1` objects.

NIGHTCHECK-2026-11-01-BRIEF §2 states the nine criteria and §5 open item 1 asked for this move: the
check ran box-local under the Wren home folder, where no committed fixture could reach it and no gate
could run it. The criteria are unchanged. What changed is the shape:

  * **Every check is a pure function over already-read input** — journal rows, sidecar reads, file
    stats, watchdog lines — so each one is exercised by a synthetic fixture rather than by a night.
    The box script computed all nine at module import from the live journal, so importing it was
    running it, and nothing could be tested without the box.
  * **The verdicts go through `verdict.make`**, which validates them. The box script hand-built the
    objects and wrote `producedBy.commit: null` with no `commitReason`, a shape `verdict.validate`
    refuses — nine invalid objects a night, for a month, because nothing read them back.
  * **Check 1's population counts DEVICES, not files.** Its criterion is "each Polar device has a
    sidecar with rows" (threshold in devices), and the box script published `checked = eligible =
    len(files)` beside it, so the denominator never matched the rule and the equality was
    unfalsifiable. A config with no Polar device now reads NOT_APPLICABLE instead of a PASS over
    nothing.

Reading a real night still needs the box. `--sample` and `--sample-json` run the identical nine checks
over synthetic input, which is what the suite and the adoption gate use.

    nightcheck.py <night>                 # read the box: journal, watchdog log, night folders
    nightcheck.py <night> --out <dir>     # where the report and the verdicts go (default ~/wren-nightcheck)
    nightcheck.py --sample <dir>          # all nine from synthetic input, into a directory
    nightcheck.py --sample-json <gate>    # ONE object from synthetic input, to stdout — the corpus-free
                                          # `emits.cmd` that tools/verdict-adoption.mjs runs in CI

Device addresses and serials are replaced by the device's short label before anything is written.

⚠️ The timestamps here are FLOATING local civil time (CLAUDE.md §🔒.1): `journalctl` is read with
`-o short-iso-precise` and the offset is dropped, so a night reads the same whatever zone the reader
sits in. They are never instants, and nothing here subtracts two of them across a DST change — the
window is built from the night date, not from an epoch. `verdict.at` is the one real UTC instant, and
it is provenance of the run, not a recording time.
"""

from __future__ import annotations

import collections
import csv
import datetime as dt
import glob
import json
import os
import re
import statistics
import subprocess
import sys
from typing import Any, Callable, NamedTuple, Sequence

import verdict

TOOL = "capture-host/nightcheck.py"
BRIEF = "briefs/NIGHTCHECK-2026-11-01-BRIEF.md"
SIDECAR_BRIEF = "briefs/RADIO-CLOCK-SIDECAR-2026-09-07-BRIEF.md"
RESIDUE_IDLE_OFF = "briefs/RESIDUE.md#2026-11-01-ring-idle-off-mid-pull-sends-a-false-night-ended"

DEFAULT_ROOT = "/srv/tepna"
DEFAULT_CONFIG = "/opt/tepna/capture-host/config.yaml"
DEFAULT_OUT = "~/wren-nightcheck"

# ── The window and the thresholds, all pre-stated (§2; no threshold comes from a night it judges) ───
WINDOW_START_HOUR = 18  # 18:00 on the night date, box local
WINDOW_MINUTES = 13 * 60 + 30  # → 07:30 the next day
RADIO_BAND_MS = 2.0  # < 2 ms reads as a radio clock (RADIO-CLOCK-SIDECAR)
JITTER_AID_MS = 50.0  # 2–50 ms as a jitter aid, above 50 as no use
MEDIAN_WIDTH = 21  # the hostAxis running-median width (clock.js CK_AXIS_WIN)
QUIET_RESTART_MIN = 10  # a `sensor offline` alert this soon after a start is the #4224 defect
NIGHT_ENDED_MIN = 5  # a `night ended` alert this soon after a mid-pull idle-off is false
RTC_PUSH_TOLERANCE_S = 2.0
WATCHDOG_LOOKBACK_MIN = 35  # how far back the daemon's own explanation for a silence may sit
UPDATE_WORN_FROM_HOUR = 21  # 21:00 → 07:00 is when somebody is wearing a device
UPDATE_WORN_TO_HOUR = 7
H10_TIMEOUT_PER_HOUR = 20

# ── The journal and log markers. Each one is a line the daemon or the box actually prints. ──────────
MARK_DAEMON_START = "Started tepna-capture.service"
MARK_OFFLINE_ALERT = "alert 'Tepna: sensor offline' delivered"
MARK_NIGHT_ENDED = "night ended' delivered"
MARK_IDLE_OFF = "powered off — idle timer"
MARK_PULL_OPEN = "pulling stored session"
# A pull ends in one of three lines. The two abandon forms are the two branches of `capture._abandon_reason`:
# the whole-op bound fired, or a bound inside the op fired first. The check knew the first form only, so the
# usual abandon, 30 s after the open, closed no pull and a false alert after it was not judged (#23700, N3).
MARK_PULL_CLOSE = (
    "stored-session pull finished",
    "stored-session pull exceeded",
    "stored-session pull was abandoned",
)
MARK_OFFLINE_OP = "offline-recording op"
MARK_H10_TIMEOUT = "link error: TimeoutError"
MARK_UPDATE = "tepna-update.sh"
MARK_UPDATE_LINKS = "BLE links:"
# THE FULL SENTENCE (board #19510, U31-1). The deferral line of the update path ends with "until the
# box is idle", so the three words alone matched the opposite decision.
MARK_UPDATE_IDLE = "box is idle — restarting the daemon"
RE_RTC_PUSH = re.compile(r"RTC pushed to host (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)")
RE_UPDATE_RESTART = re.compile(r"tepna-update\.sh\[\d+\]: daemon restarted on (\w+)")
RE_UPDATE_RUN = re.compile(r"tepna-update\.sh\[(\d+)\]: ")
RE_OCCURRENCE = re.compile(r"\(occurrence (\d+) of this condition this run\)")
RE_WATCHDOG_FIX = re.compile(r"(\S+) FIXING \(silent stream: (.*)\) — restart")
RE_JOURNAL_LINE = re.compile(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+)[+-]\d{2}:?\d{2} \S+ (.*)")

POLAR = ("H10", "Sense")
_NAME_LABELS = (("O2Ring", "ring"), ("H10", "H10"), ("Sense", "Sense"))
_TEXT_LABELS = (("O2Ring", "ring"), ("H10", "H10"), ("Verity", "Sense"), ("Sense", "Sense"))
_RE_ADDR = re.compile(r"([0-9A-F]{2}[:-]){5}[0-9A-F]{2}", re.I)
_RE_SERIAL = re.compile(r"\b[0-9A-F]{8}\b")
_RE_SERIAL_IN_NAME = re.compile(r"(?<=_)[A-Z0-9]{8}(?=_)")

Row = tuple[dt.datetime, str]


class Device(NamedTuple):
    """One configured device, reduced to what the report may say about it."""

    label: str
    name: str
    address: str
    # A known backup device that nobody is expected to wear (`optional: true` in the config). Check 6 asks
    # each OTHER device for a stream file.
    optional: bool = False


class Sidecar(NamedTuple):
    """One `*_RADIOCLOCK.csv` read: the census numbers and the frame-change deltas check 2 needs."""

    path: str
    label: str
    rows: int
    first: str | None
    last: str | None
    deltas: list[float]


class FileStat(NamedTuple):
    """One night stream file, as check 6 reads it."""

    path: str
    label: str
    size: int
    mtime: dt.datetime


class Inputs(NamedTuple):
    """Everything the nine checks read. One of these comes from the box, another from `sample_inputs`."""

    night: str
    t0: dt.datetime
    t1: dt.datetime
    devices: list[Device]
    capture: list[Row]
    system: list[Row]
    sidecars: list[Sidecar]
    files: list[FileStat]
    watchdog: list[str]
    # Each input the box could not read, as (input, reason). An input here reads as empty above, so
    # every check that needs it becomes NOT_RUN in `run` and never judges the empty stand-in (§∅).
    unread: tuple[tuple[str, str], ...] = ()


class Unread(Exception):
    """A box input that exists in principle but did not read. The message is the reason."""


# ═══ Labels and scrubbing ═══════════════════════════════════════════════════════════════════════════


def label_for_name(name: str) -> str:
    """The short label for a configured device name. `device` when the name matches no known family —
    a label, never an invented identity."""
    for needle, label in _NAME_LABELS:
        if needle in name:
            return label
    return "device"


def devices_from_config(cfg: dict | None) -> list[Device]:
    """The configured devices, address upper-cased for the case-insensitive matching below."""
    out = []
    for d in (cfg or {}).get("devices") or []:
        name = d.get("name") or ""
        out.append(Device(label_for_name(name), name, (d.get("address") or "").upper(), bool(d.get("optional"))))
    return out


def scrub(text: str, devices: Sequence[Device], root: str = DEFAULT_ROOT) -> str:
    """Replace every address, name and serial by its label before the text is written. The two regex
    passes after the named replacements catch a device the config does not list."""
    for dev in devices:
        if dev.address:
            text = text.replace(dev.address, dev.label).replace(dev.address.replace(":", "-"), dev.label)
        if dev.name:
            text = text.replace(dev.name, dev.label)
    text = _RE_ADDR.sub("<addr>", text)
    text = _RE_SERIAL.sub("<serial>", text)
    text = _RE_SERIAL_IN_NAME.sub("<serial>", text)
    return text.replace(root, "<root>")


def label_of(text: str, devices: Sequence[Device]) -> str | None:
    """Which device a line is about, by family word first and by configured name or address second.
    `None` when nothing in the text names a device — the caller decides what to print for that."""
    for needle, label in _TEXT_LABELS:
        if needle in text:
            return label
    upper = text.upper()
    for dev in devices:
        if dev.name and dev.name in text:
            return dev.label
        if dev.address and (dev.address in upper or dev.address.replace(":", "-") in upper):
            return dev.label
    return None


def worn_labels(devices: Sequence[Device]) -> list[str]:
    """The Polar devices, in config order without repeats. The ring writes no sensor stamp (§2), so
    checks 1 and 2 judge these only."""
    out: list[str] = []
    for dev in devices:
        if dev.label in POLAR and dev.label not in out:
            out.append(dev.label)
    return out


def expected_labels(devices: Sequence[Device]) -> list[str]:
    """The devices that must record a night, in config order without repeats: each one that is not `optional`.
    The check does not know which device a person wore, and the config is the one statement of it."""
    out: list[str] = []
    for dev in devices:
        if not dev.optional and dev.label not in out:
            out.append(dev.label)
    return out


def address_of(devices: Sequence[Device], label: str) -> str:
    """The configured address for a label, or `""` when the config gives none."""
    return next((d.address for d in devices if d.label == label), "")


# ═══ The window ═════════════════════════════════════════════════════════════════════════════════════


def night_window(night: str) -> tuple[dt.datetime, dt.datetime]:
    """18:00 on the night date → 07:30 the next day, as floating local civil time (§🔒.1)."""
    t0 = dt.datetime.fromisoformat(night).replace(hour=WINDOW_START_HOUR)
    return t0, t0 + dt.timedelta(minutes=WINDOW_MINUTES)


def window_hours(t0: dt.datetime, t1: dt.datetime) -> int:
    """Whole clock hours in the window — the denominator check 9 judges per hour.

    Floor division of one timedelta by another, never `int(seconds // 3600)`: the integer division is
    the whole statement, so no float rounding sits between the span and the count."""
    return (t1 - t0) // dt.timedelta(hours=1)


# ═══ Readers (the only functions that touch the box) ════════════════════════════════════════════════


def parse_journal(text: str) -> list[Row]:
    """`journalctl -o short-iso-precise` → floating rows. A line the pattern does not match is
    dropped: it carries no stamp, and §🔒.6 forbids inventing one."""
    rows: list[Row] = []
    for line in text.splitlines():
        m = RE_JOURNAL_LINE.match(line)
        if m:
            rows.append((dt.datetime.fromisoformat(m.group(1)), m.group(2)))
    return rows


def read_journal(
    t0: dt.datetime,
    t1: dt.datetime,
    units: Sequence[str],
    runner: Callable[..., Any] = subprocess.run,
) -> list[Row]:
    """The journal for the window, for the named units or for the whole system when none are named.

    `units` carries no default: a caller that drops it reads the WHOLE journal where it meant one
    unit, and the two reads in `collect` differ by that argument alone.

    ⚠️ A WINDOW WITH NO ROW IS AN `Unread`, never an empty night. `journalctl` prints `-- No entries --`
    and exits 0 when it finds nothing, and the box logs every minute of a night. As a `[]` that answer
    let check 9 PASS over zero connects and check 7 find no line against a restart."""
    argv = [
        "journalctl",
        "--no-pager",
        "-o",
        "short-iso-precise",
        "--since",
        t0.isoformat(sep=" "),
        "--until",
        t1.isoformat(sep=" "),
    ]
    for unit in units:
        argv += ["-u", unit]
    try:
        done = runner(argv, capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise Unread(f"journalctl did not run ({type(e).__name__})") from None
    if done.returncode != 0:
        raise Unread(f"journalctl exited {done.returncode}")
    if done.stdout is None:
        raise Unread("journalctl returned no output stream")
    rows = parse_journal(done.stdout)
    if not rows:
        if "-- No entries --" in done.stdout:
            raise Unread("journalctl found no entry in the window")
        raise Unread("journalctl printed no stamped row")
    return rows


def night_folders(root: str, night: str) -> list[str]:
    """The night's own date folder and the next day's — a night crosses midnight."""
    nxt = (dt.date.fromisoformat(night) + dt.timedelta(days=1)).isoformat()
    return [os.path.join(root, "captures", night), os.path.join(root, "captures", nxt)]


def night_files(folders: Sequence[str], pattern: str, t0: dt.datetime, t1: dt.datetime) -> list[str]:
    """Files matching `pattern` whose last write falls inside the window."""
    out = []
    for folder in folders:
        for path in glob.glob(os.path.join(folder, pattern)):
            if t0 <= dt.datetime.fromtimestamp(os.stat(path).st_mtime) <= t1:
                out.append(path)
    return sorted(out)


def read_sidecar(path: str, label: str) -> Sidecar:
    """One sidecar: row count, first and last stamp, and the frame-change deltas.

    `d = last_sensor_ns/1e6 − anchor_us/1e3` in ms, kept only where `last_sensor_ns` CHANGED — one
    row per new device frame. A row whose two columns do not both parse as integers contributes no
    delta and is not counted as a frame change: it was not measured (§∅)."""
    rows, first, last = 0, None, None
    deltas: list[float] = []
    prev: str | None = None
    with open(path, newline="", encoding="utf-8") as fh:
        reader = csv.DictReader(fh, delimiter=";")
        fields = reader.fieldnames or []
        stamp_field = fields[0] if fields else ""
        for row in reader:
            rows += 1
            stamp = row.get(stamp_field)
            first = stamp if first is None else first
            last = stamp
            sensor, anchor = row.get("last_sensor_ns"), row.get("anchor_us")
            if not sensor or not anchor or sensor == prev:
                continue
            prev = sensor
            try:
                deltas.append(int(sensor) / 1e6 - int(anchor) / 1e3)
            except ValueError:  # a row whose stamp pair is not an integer is not a frame change
                continue
    return Sidecar(path, label, rows, first, last, deltas)


def read_sidecars(paths: Sequence[str], devices: Sequence[Device]) -> list[Sidecar]:
    """Every sidecar in the night, labelled from its filename.

    A sidecar that does not read is an `Unread`, as the watchdog log is. `UnicodeDecodeError` is a
    `ValueError`, and `main` read it as a bad night date: one bad byte gave exit 2 and no report (#23700, N4)."""
    try:
        return [read_sidecar(p, label_of(os.path.basename(p), devices) or "device") for p in paths]
    except (OSError, UnicodeDecodeError) as e:
        raise Unread(f"a RADIOCLOCK sidecar did not read ({type(e).__name__})") from None


def read_file_stats(paths: Sequence[str], devices: Sequence[Device]) -> list[FileStat]:
    """Size and last write for each night stream file."""
    out = []
    for path in paths:
        st = os.stat(path)
        label = label_of(os.path.basename(path), devices) or "device"
        out.append(FileStat(path, label, st.st_size, dt.datetime.fromtimestamp(st.st_mtime)))
    return out


def read_watchdog(root: str) -> list[str]:
    """The watchdog log, or no lines when the box never wrote one. An absent log is not a restart.

    Only an ABSENT log means that: a log the box wrote and this run cannot read is an `Unread`, so
    check 7 never reports "no restart" over lines it never saw."""
    try:
        with open(os.path.join(root, "captures", "watchdog.log"), encoding="utf-8") as fh:
            return fh.read().splitlines()
    except FileNotFoundError:
        return []
    except (OSError, UnicodeDecodeError) as e:
        raise Unread(f"the watchdog log did not read ({type(e).__name__})") from None


def read_config(path: str) -> dict:
    """The capture config, for the device roster. An `Unread` when it cannot be read, parsed or is no
    mapping: an empty roster would let three checks claim the config names no device.

    `yaml` is imported HERE and not at module scope on purpose: `--sample-json` is the corpus-free
    emission the adoption gate runs in the Node lane, where nothing installs requirements.txt. A
    top-level import would make that gate depend on a wheel the lane never promised."""
    import yaml

    try:
        with open(path, encoding="utf-8") as fh:
            loaded = yaml.safe_load(fh)
    except (OSError, UnicodeDecodeError, yaml.YAMLError) as e:
        raise Unread(f"the config did not read ({type(e).__name__})") from None
    if not isinstance(loaded, dict):
        raise Unread(f"the config holds a {type(loaded).__name__}, not a mapping")
    return loaded


def collect(night: str, root: str = DEFAULT_ROOT, config: str = DEFAULT_CONFIG, **kw: Any) -> Inputs:
    """Read the box once, into the one structure the nine checks consume."""
    t0, t1 = night_window(night)
    unread: list[tuple[str, str]] = []

    def attempt(name: str, read: Callable[[], Any], empty: Any) -> Any:
        try:
            return read()
        except Unread as e:
            unread.append((name, str(e)))
            return empty

    devices = devices_from_config(attempt("config", lambda: read_config(config), None))
    folders = night_folders(root, night)
    streams = [
        p
        for p in night_files(folders, "*.txt", t0, t1) + night_files(folders, "*.dat", t0, t1)
        if not re.search(r"(RUNS|SEAMS)\.txt$", p)
    ]
    return Inputs(
        night=night,
        t0=t0,
        t1=t1,
        devices=devices,
        capture=attempt("capture journal", lambda: read_journal(t0, t1, ["tepna-capture"], **kw), []),
        system=attempt("system journal", lambda: read_journal(t0, t1, (), **kw), []),
        sidecars=attempt(
            "RADIOCLOCK sidecars",
            lambda: read_sidecars(night_files(folders, "*_RADIOCLOCK.csv", t0, t1), devices),
            [],
        ),
        files=read_file_stats(streams, devices),
        watchdog=attempt("watchdog log", lambda: read_watchdog(root), []),
        unread=tuple(unread),
    )


# ═══ The nine checks. Each one is pure, and each returns (verdict, report lines). ═══════════════════

Check = tuple[dict, list[str]]


def _verdict(
    gate: str,
    status: str,
    checked: int,
    eligible: int,
    criterion: dict,
    result: Any,
    reason: str | None,
    evidence: Sequence[str] = (),
) -> dict:
    """One `tepna.verdict/1`, validated by `verdict.make`. The brief is evidence for every gate,
    because the brief is where the criterion was written before the night ran.

    A NOT_RUN or NOT_APPLICABLE carries `result: null` — the contract refuses any other shape there,
    and rightly: a check that did not run measured nothing, so a count of 0 beside it would be a
    number standing in for an absence (§∅). This is the one place that holds the rule, so no check can
    get it wrong on its own."""
    if status in ("NOT_RUN", "NOT_APPLICABLE"):
        result = None
    return verdict.make(
        gate=gate,
        status=status,
        population={"checked": checked, "eligible": eligible, "excluded": eligible - checked},
        criterion=criterion,
        result=result,
        evidence=[BRIEF, TOOL, *evidence],
        reason=reason,
        tool=TOOL,
    )


def judged_labels(devices: Sequence[Device], sidecars: Sequence[Sidecar]) -> list[str]:
    """The Polar devices that checks 1 and 2 judge. An `optional` device with no sidecar is out: nobody
    must wear a backup device, so its absence is no shortfall (Tern #23774). A sidecar that exists keeps
    its device in, and so does a second config entry for the label that is not `optional`."""
    expected = expected_labels(devices)
    have = {s.label for s in sidecars}
    return [w for w in worn_labels(devices) if w in expected or w in have]


NO_POLAR = "no Polar device in the config"
ONLY_OPTIONAL = "each Polar device of the config is optional and has no sidecar"


def check_radioclock_census(sidecars: Sequence[Sidecar], devices: Sequence[Device]) -> Check:
    """1 · Each Polar device has a `*_RADIOCLOCK.csv` with rows. An `optional` device with no sidecar is
    not in the population (`judged_labels`)."""
    worn = judged_labels(devices, sidecars)
    lines = [f"- {s.label}: {s.rows} rows, {s.first} → {s.last}" for s in sidecars]
    have = sorted({s.label for s in sidecars if s.rows})
    missing = [w for w in worn if w not in have]
    checked = len([w for w in worn if w in have])
    if not worn:
        status: str | None = "NOT_APPLICABLE"
        why: str | None = (
            f"{ONLY_OPTIONAL if worn_labels(devices) else NO_POLAR}, and only a Polar row carries a device clock"
        )
    elif not sidecars:
        status, why = "NOT_RUN", "no RADIOCLOCK sidecar in the night folders"
    elif missing:
        status, why = "SHORTFALL", f"no sidecar with rows for {missing}"
    else:
        status, why = "PASS", None
    return _verdict(
        "nightcheck-radioclock-census",
        str(status),
        checked,
        len(worn),
        {"name": "sidecar_per_polar_device", "threshold": len(worn), "unit": "devices", "direction": "gte"},
        {"devices": have, "files": len(sidecars)},
        why,
    ), lines or ["- no RADIOCLOCK sidecar in the night folders"]


def anchor_spread(deltas: Sequence[float]) -> float | None:
    """The robust spread of the frame-change deltas, in ms, or `None` below the window the median
    needs. Detrend with a running median of width `MEDIAN_WIDTH`, then 1.4826 × MAD of the residuals.

    The CENTRES are thinned for a bounded run time on a 130k-row night; each window stays 21 wide, so
    the statistic is the same one at every corpus size."""
    if len(deltas) < MEDIAN_WIDTH:
        return None
    half = MEDIAN_WIDTH // 2
    step = len(deltas) // 20000 + 1
    resid = [
        deltas[i] - statistics.median(deltas[i - half : i + half + 1]) for i in range(half, len(deltas) - half, step)
    ]
    med = statistics.median(resid)
    return 1.4826 * statistics.median(abs(x - med) for x in resid)


def band_of(spread: float) -> str:
    """The RADIO-CLOCK-SIDECAR band for a spread: a radio clock, a jitter aid, or no use."""
    if spread < RADIO_BAND_MS:
        return "radio"
    return "jitter-aid" if spread <= JITTER_AID_MS else "ignore"


def check_radio_anchor_spread(sidecars: Sequence[Sidecar], devices: Sequence[Device] = ()) -> Check:
    """2 · The robust anchor-residual spread is inside the radio band for each Polar device.

    EACH Polar device: those of the config and those with a sidecar, without an `optional` device that
    has no sidecar (`judged_labels`). A device with no judgement gives
    SHORTFALL, because a PASS over one of two devices said nothing about the other (#23700, N2). A device
    above the band is a FAIL first: that one was measured."""
    lines: list[str] = []
    grouped: dict[str, list[float]] = {}
    for s in sidecars:
        if s.label in POLAR:
            grouped.setdefault(s.label, []).extend(s.deltas)
        else:
            lines.append(f"- {s.label}: no device sensor clock in its rows — not judged")
    res: dict[str, dict] = {}
    for label in sorted(grouped):
        deltas = grouped[label]
        spread = anchor_spread(deltas)
        if spread is None:
            lines.append(f"- {label}: {len(deltas)} frame-change rows — below the {MEDIAN_WIDTH} the median needs")
            continue
        res[label] = {"n": len(deltas), "spread_ms": round(spread, 3), "band": band_of(spread)}
        lines.append(f"- {label}: n={len(deltas)} frame changes, spread {spread:.3f} ms → band `{band_of(spread)}`")
    worn = judged_labels(devices, sidecars)
    population = worn + [g for g in sorted(grouped) if g not in worn]
    lines += [f"- {w}: no sidecar in the night folders — not judged" for w in worn if w not in grouped]
    unjudged = [p for p in population if p not in res]
    if not population:
        status, why = (
            "NOT_APPLICABLE",
            f"{ONLY_OPTIONAL if worn_labels(devices) else NO_POLAR} and no Polar sidecar in the night folders",
        )
    elif not grouped:
        status, why = "NOT_RUN", "no Polar sidecar in the night folders"
    elif not res:
        status, why = "NOT_RUN", f"no device reached the {MEDIAN_WIDTH} frame-change rows the median needs"
    elif not all(v["spread_ms"] < RADIO_BAND_MS for v in res.values()):
        status, why = "FAIL", f"at least one device reads above the {RADIO_BAND_MS:g} ms radio band"
    elif unjudged:
        status, why = "SHORTFALL", f"no judgement for {unjudged}"
    else:
        status, why = "PASS", None
    return _verdict(
        "nightcheck-radio-anchor-spread",
        status,
        len(res),
        len(population),
        {
            "name": "polar_devices_outside_the_radio_band",
            "threshold": 0,
            "unit": "devices",
            "direction": "lte",
        },
        {"devices": res, "judged": len(res), "eligible": population, "unjudged": unjudged},
        why,
        [SIDECAR_BRIEF],
    ), lines or ["- no sidecar to judge"]


def check_quiet_restart(capture: Sequence[Row], system: Sequence[Row]) -> Check:
    """3 · A daemon start sends no `sensor offline` alert — the second witness for #4224."""
    starts = [t for t, m in system if MARK_DAEMON_START in m]
    alerts = [t for t, m in capture if MARK_OFFLINE_ALERT in m]
    lines, loud = [], 0
    for start in starts:
        hit = [a for a in alerts if start <= a <= start + dt.timedelta(minutes=QUIET_RESTART_MIN)]
        loud += int(bool(hit))
        lines.append(f"- start {start:%H:%M:%S}: {len(hit)} `sensor offline` alert(s) within {QUIET_RESTART_MIN} min")
    lines.append(f"- `sensor offline` alerts in the whole window: {len(alerts)}")
    if not starts:
        status, why = "NOT_APPLICABLE", "no daemon start in the window"
    elif loud:
        status, why = "FAIL", f"{loud} start(s) sent an offline alert"
    else:
        status, why = "PASS", None
    return _verdict(
        "nightcheck-quiet-restart",
        status,
        len(starts),
        len(starts),
        {
            "name": "offline_alert_within_10min_of_start",
            "threshold": 0,
            "unit": "starts",
            "direction": "lte",
        },
        {"starts": len(starts), "loud_starts": loud},
        why,
    ), lines


def pull_spans(capture: Sequence[Row]) -> list[tuple[dt.datetime, dt.datetime]]:
    """The closed stored-session pulls. A pull still open at the window edge closes nothing: its span
    is unknown, and an unknown span judges no idle-off (§∅)."""
    spans, opened = [], None
    for t, m in capture:
        if MARK_PULL_OPEN in m:
            opened = t
        elif opened and any(mark in m for mark in MARK_PULL_CLOSE):
            spans.append((opened, t))
            opened = None
    return spans


def check_idle_off_mid_pull(capture: Sequence[Row], devices: Sequence[Device]) -> Check:
    """4 · A device powering off on its idle timer inside a pull sends no `night ended` alert."""
    spans = pull_spans(capture)
    idle = [(t, m) for t, m in capture if MARK_IDLE_OFF in m]
    ended = [t for t, m in capture if MARK_NIGHT_ENDED in m]
    lines, inside, false_alerts = [], 0, 0
    for t, m in idle:
        if not any(a <= t <= b for a, b in spans):
            continue
        inside += 1
        hit = [e for e in ended if t <= e <= t + dt.timedelta(minutes=NIGHT_ENDED_MIN)]
        false_alerts += int(bool(hit))
        lines.append(
            f"- {t:%H:%M:%S} {label_of(m, devices) or 'device'} idle-off inside a pull; "
            f"night-ended alert after: {bool(hit)}"
        )
    lines.append(f"- pulls: {len(spans)} · idle-off lines: {len(idle)} · inside a pull: {inside}")
    if not spans:
        status, why = "NOT_APPLICABLE", "no stored-session pull in the window"
    elif false_alerts:
        status, why = "FAIL", f"{false_alerts} false night-ended alert(s)"
    else:
        status, why = "PASS", None
    return _verdict(
        "nightcheck-idle-off-mid-pull",
        status,
        len(spans),
        len(spans),
        {
            "name": "false_night_ended_after_mid_pull_idle_off",
            "threshold": 0,
            "unit": "alerts",
            "direction": "lte",
        },
        {"pulls": len(spans), "idle_off_inside": inside, "false_alerts": false_alerts},
        why,
        [RESIDUE_IDLE_OFF],
    ), lines


def check_rtc_push_time(capture: Sequence[Row]) -> Check:
    """5 · Each `RTC pushed to host` stamp equals the time the line was logged.

    The 2026-11-01 05:43 push carried the pre-DST offset: a daemon process that started before the
    02:00 change kept the old one and set the ring an hour ahead (§4.1 finding 1)."""
    lines, off, pushes = [], 0, 0
    for t, m in capture:
        found = RE_RTC_PUSH.search(m)
        if not found:
            continue
        pushes += 1
        pushed = dt.datetime.fromisoformat(found.group(1))
        lag = (pushed - t.replace(microsecond=0)).total_seconds()
        off += int(abs(lag) > RTC_PUSH_TOLERANCE_S)
        lines.append(f"- {t:%H:%M:%S} pushed {pushed:%H:%M:%S} (Δ {lag:+.0f} s)")
    if not pushes:
        status, why = "NOT_RUN", "no RTC push in the window"
    elif off:
        status, why = "FAIL", f"{off} push(es) off by > {RTC_PUSH_TOLERANCE_S:g} s"
    else:
        status, why = "PASS", None
    return _verdict(
        "nightcheck-rtc-push-time",
        status,
        pushes,
        pushes,
        {"name": "abs_push_minus_log_time", "threshold": RTC_PUSH_TOLERANCE_S, "unit": "s", "direction": "lte"},
        {"pushes": pushes, "off": off},
        why,
    ), lines or ["- no RTC push in the window"]


def check_coverage_census(files: Sequence[FileStat], devices: Sequence[Device]) -> Check:
    """6 · Each worn device wrote stream files whose last write falls inside the window.

    THE POPULATION IS DEVICES, as it is in check 1: each device of the config that is not `optional`. The
    check counted files before, so one file of the ring gave PASS for a night with no chest strap file
    (#23700, N1). A device with no file that holds bytes gives SHORTFALL, and the reason names it.

    A FILE OF 0 BYTES WROTE NOTHING. It is excluded from the files the check counts, and the result
    names it, because a PASS carries no reason. Every file empty is a FAIL: the files were read, and
    they hold no sample."""
    lines = [
        f"- {f.label} `{scrub(os.path.basename(f.path), devices)}`: {f.size:,} B, last write {f.mtime:%m-%d %H:%M}"
        + (" (empty)" if f.size == 0 else "")
        for f in files
    ]
    written = [f for f in files if f.size > 0]
    empty = [f for f in files if f.size == 0]
    expected = expected_labels(devices)
    have = {f.label for f in written}
    missing = [w for w in expected if w not in have]
    if not expected:
        status, why = "NOT_APPLICABLE", "the config names no device that must record"
    elif not files:
        status, why = "NOT_RUN", "no stream file written in the window"
    elif not written:
        status, why = "FAIL", f"all {len(empty)} stream file(s) in the window hold 0 bytes"
    elif missing:
        status, why = "SHORTFALL", f"no stream file with bytes for {missing}"
    else:
        status, why = "PASS", None
    return _verdict(
        "nightcheck-coverage-census",
        status,
        len(expected) - len(missing),
        len(expected),
        {"name": "devices_with_a_stream_file", "threshold": len(expected), "unit": "devices", "direction": "gte"},
        {
            "files": len(written),
            "devices": sorted(have),
            "missing_devices": missing,
            "empty_files": len(empty),
            "empty_devices": sorted({f.label for f in empty}),
        },
        why,
    ), lines or ["- no stream file written in the window"]


def check_watchdog_false_restart(
    watchdog: Sequence[str], capture: Sequence[Row], devices: Sequence[Device], t0: dt.datetime, t1: dt.datetime
) -> Check:
    """7 · The watchdog restarts nothing for a silence the daemon already explained.

    At 15:00 on 2026-11-01 it restarted the daemon while the Sense was in an offline-recording op and
    the ring was off the finger: the connected-but-silent rule reads neither state (§4.1 finding 2)."""
    lines, restarts, explained = [], 0, 0
    for line in watchdog:
        found = RE_WATCHDOG_FIX.match(line)
        if not found:
            continue
        when = dt.datetime.fromisoformat(found.group(1)).replace(tzinfo=None)
        if not t0 <= when <= t1:
            continue
        restarts += 1
        names = []
        window = [m for t, m in capture if when - dt.timedelta(minutes=WATCHDOG_LOOKBACK_MIN) <= t <= when]
        for part in found.group(2).split(";"):
            label = label_of(part, devices) or "device"
            address = address_of(devices, label)
            op = bool(address) and any(MARK_OFFLINE_OP in m and address in m.upper() for m in window)
            pull = label == "ring" and any(MARK_PULL_OPEN in m for m in window)
            names.append(f"{label}{' (offline-recording op)' if op else ''}{' (pull)' if pull else ''}")
            explained += int(op or pull)
        lines.append(f"- {when:%H:%M:%S} restart for silent {', '.join(names)}")
    if not restarts:
        status, why = "NOT_APPLICABLE", "no watchdog restart in the window"
    elif explained:
        status, why = "FAIL", f"{explained} silence(s) the daemon already explained"
    else:
        status, why = "PASS", None
    return _verdict(
        "nightcheck-watchdog-false-restart",
        status,
        restarts,
        restarts,
        {
            "name": "silent_restart_explained_by_daemon_state",
            "threshold": 0,
            "unit": "devices",
            "direction": "lte",
        },
        {"restarts": restarts, "explained_silences": explained},
        why,
    ), lines or ["- no watchdog restart in the window"]


def check_update_restart(system: Sequence[Row]) -> Check:
    """8 · The auto-update path restarts the daemon in worn hours only when nobody wears a device.

    A restart preceded by `box is idle — restarting the daemon` does not count: the update path saw no
    link and no recording, which is the deferral working. Reading the links line alone made check 8
    FAIL falsely on 2026-11-01, twice (§4 finding 3).

    EACH UPDATE RUN HAS ITS OWN LINES (board #19510, U31-1). The two facts stayed set from one run to
    the next, so a line of a tick at 22:35 excused a forced restart at 23:30. A restart now reads the
    lines of its own run only. The process number in the journal tag names the run."""
    lines, restarts, worn = [], 0, 0
    runs: dict[str, dict[str, Any]] = {}
    for t, m in system:
        tag = RE_UPDATE_RUN.search(m)
        if not tag:
            continue
        run = runs.setdefault(tag.group(1), {"links": None, "idle": False})
        if MARK_UPDATE_LINKS in m:
            run["links"] = m[tag.end() :]
        if MARK_UPDATE_IDLE in m:
            run["idle"] = True
        found = RE_UPDATE_RESTART.search(m)
        if not found:
            continue
        links, idle = run["links"], run["idle"]
        restarts += 1
        charger = bool(links and "charger" in links)
        in_worn_hours = t.hour >= UPDATE_WORN_FROM_HOUR or t.hour < UPDATE_WORN_TO_HOUR
        worn += int(in_worn_hours and not charger and not idle)
        why_line = links or ("box is idle: no link and no recording" if idle else "no links line")
        lines.append(f"- {t:%H:%M:%S} restart on `{found.group(1)[:9]}` · {why_line}")
        del runs[tag.group(1)]
    if not restarts:
        status, why = "NOT_APPLICABLE", "no auto-update restart in the window"
    elif worn:
        status, why = "FAIL", f"{worn} restart(s) in worn hours"
    else:
        status, why = "PASS", None
    return _verdict(
        "nightcheck-update-restart",
        status,
        restarts,
        restarts,
        {
            "name": "update_restart_during_worn_hours_21_07",
            "threshold": 0,
            "unit": "restarts",
            "direction": "lte",
        },
        {"restarts": restarts, "in_worn_hours": worn},
        why,
    ), lines or ["- no auto-update restart in the window"]


def _logged_before(n: int) -> int:
    """The occurrence number of the line that the daemon wrote before the line with number `n`.

    `capture._log_link_error` writes the occurrences 1 to 9, then 25, 50, 75, then each 100. The
    answer is the largest of those numbers below `n`, and 0 when there is none."""
    return max((k for k in (*range(10), 25, 50, 75, *range(100, n, 100)) if k < n), default=0)


def check_h10_connect_rate(
    capture: Sequence[Row], devices: Sequence[Device], hours: int, system: Sequence[Row] = ()
) -> Check:
    """9 · Fewer than 20 H10 connect timeouts in each clock hour (owner addition).

    A LINE IS NOT ONE TIMEOUT (board #19510, U31-2). The daemon writes the occurrences 1 to 9, then
    25, 50, 75, then each 100, so a count of lines stops at 13 for the first 100 timeouts and the limit
    of 20 was out of reach. Each line carries its occurrence number, and the number says how many
    timeouts came with no line before it. Those go to the hour of the line when the line before it
    is in the same hour. If it is not, no hour can take them. A run that reached occurrence 9 ends
    with a line at 9 or above, and more timeouts with no line can follow that line. The count of
    such a run is a lower bound, so the check gives UNKNOWN when no hour reached the limit. The number
    starts at 1 again after a daemon restart, and the rule holds for each run.

    A WINDOW WITH NO LINE IS NOT A WINDOW WITH NO TIMEOUT (board #20017). The number counts from the
    daemon start, and that start can be before the window. A run that is past occurrence 9 writes no
    line for as many as 99 timeouts. Only a line of the run that holds the window start says where its
    number is. That run ends at the first daemon start of `system`. When it wrote no line, the check
    gives UNKNOWN."""
    address = address_of(devices, "H10")
    # A Counter, not a dict with a 0 default: this is an accumulator over lines the journal HAS, and an
    # hour that appears in no line is absent from the result rather than a counted zero (§∅).
    per_hour: collections.Counter[str] = collections.Counter()
    not_placed, lower_bound = 0, False
    hits: list[tuple[str, int]] = []
    first_start = min((t for t, m in system if MARK_DAEMON_START in m), default=None)
    start_known = False
    for t, m in capture:
        if not (MARK_H10_TIMEOUT in m and address and address in m.upper()):
            continue
        start_known = start_known or first_start is None or t < first_start
        found = RE_OCCURRENCE.search(m)
        hits.append((t.strftime("%m-%d %H:00"), int(found.group(1) if found else "1")))
    # Each line with the line before it. The first line has none.
    for last, (hour, n) in zip([None, *hits], hits):
        before = _logged_before(n)
        per_hour[hour] += 1
        if last == (hour, before):
            per_hour[hour] += n - before - 1
        else:
            not_placed += n - before - 1
        lower_bound = lower_bound or n >= 9
    lines = [f"- {k}: {v}" for k, v in sorted(per_hour.items())]
    if not_placed:
        lines.append(f"- {not_placed} timeout(s) with no line and no known hour")
    if lower_bound:
        lines.append("- a run reached occurrence 9, so its count is a lower bound")
    if address and not start_known:
        lines.append("- the run at the window start wrote no H10 timeout line, so its count is not known")
    over = [k for k, v in per_hour.items() if v >= H10_TIMEOUT_PER_HOUR]
    worst = max(per_hour.values(), default=0)
    if not address:
        status, why = "NOT_APPLICABLE", "no H10 address in the config, so no line can be attributed to it"
    elif over:
        status, why = "FAIL", f"{len(over)} hour(s) at or above {H10_TIMEOUT_PER_HOUR}"
    elif lower_bound:
        status, why = "UNKNOWN", "the journal holds fewer lines than timeouts, so the count is a lower bound"
    elif not start_known:
        status, why = "UNKNOWN", "the run at the window start wrote no line, so its count is not known"
    else:
        status, why = "PASS", None
    return _verdict(
        "nightcheck-h10-connect-rate",
        status,
        hours if address else 0,
        hours if address else 0,
        {
            "name": "h10_connect_timeouts_in_the_worst_hour",
            "threshold": H10_TIMEOUT_PER_HOUR - 1,
            "unit": "per hour",
            "direction": "lte",
        },
        {
            "total": sum(per_hour.values()) + not_placed,
            "worst_hour": worst,
            "hours_over": len(over),
            "not_placed": not_placed,
            "lower_bound": lower_bound,
            "start_known": start_known,
        },
        why,
    ), lines or ["- no H10 connect timeout in the window"]


# ═══ The run ════════════════════════════════════════════════════════════════════════════════════════

TITLES = (
    "1 · Radio-clock sidecars",
    "2 · Radio-anchor spread",
    "3 · Quiet restart (#4224)",
    "4 · Idle-off during a pull",
    "5 · RTC push equals host time",
    "6 · Night coverage (stream files)",
    "7 · Watchdog false restarts",
    "8 · Auto-update restarts",
    "9 · H10 connect failures",
)


# The box inputs each check judges, in brief order. A check whose input is unread becomes NOT_RUN.
NEEDS = (
    ("config", "RADIOCLOCK sidecars"),
    ("config", "RADIOCLOCK sidecars"),
    ("capture journal", "system journal"),
    ("capture journal",),
    ("capture journal",),
    ("config",),
    ("watchdog log", "capture journal", "config"),
    ("system journal",),
    ("capture journal", "system journal", "config"),
)


def not_run_over_unread(check: Check, needs: Sequence[str], unread: Sequence[tuple[str, str]]) -> Check:
    """The check as it ran, or a NOT_RUN naming each input it needs that the box did not read."""
    missed = [f"the {name} did not read: {why}" for name, why in unread if name in needs]
    if not missed:
        return check
    v, _ = check
    reason = "; ".join(missed)
    return _verdict(v["gate"], "NOT_RUN", 0, 0, v["criterion"], None, reason), [f"- not run: {reason}"]


def run(inputs: Inputs) -> list[Check]:
    """The nine checks over one night's input, in brief order."""
    hours = window_hours(inputs.t0, inputs.t1)
    checks = [
        check_radioclock_census(inputs.sidecars, inputs.devices),
        check_radio_anchor_spread(inputs.sidecars, inputs.devices),
        check_quiet_restart(inputs.capture, inputs.system),
        check_idle_off_mid_pull(inputs.capture, inputs.devices),
        check_rtc_push_time(inputs.capture),
        check_coverage_census(inputs.files, inputs.devices),
        check_watchdog_false_restart(inputs.watchdog, inputs.capture, inputs.devices, inputs.t0, inputs.t1),
        check_update_restart(inputs.system),
        check_h10_connect_rate(inputs.capture, inputs.devices, hours, inputs.system),
    ]
    return [not_run_over_unread(c, needs, inputs.unread) for c, needs in zip(checks, NEEDS, strict=True)]


def report(inputs: Inputs, checks: Sequence[Check], at: str) -> str:
    """The Markdown report. Every line is scrubbed of addresses, names and serials before it lands."""
    out = [
        f"# Night check {inputs.night} (window {inputs.t0:%m-%d %H:%M} → {inputs.t1:%m-%d %H:%M}, run {at})",
        "",
        "| check | status |",
        "|---|---|",
    ]
    out += [f"| {v['gate']} | {v['status']} |" for v, _ in checks]
    out.append("")
    if inputs.unread:
        out.append("Inputs the box did not read:")
        out += [f"- {name}: {why}" for name, why in inputs.unread]
        out.append("")
    for title, (v, lines) in zip(TITLES, checks):
        out.append(f"## {title} — {v['status']}\n")
        out += [scrub(x, inputs.devices) for x in lines]
        if v["reason"]:
            out.append(f"\nReason: {scrub(v['reason'], inputs.devices)}")
        out.append("")
    return "\n".join(out) + "\n"


def write_out(out_dir: str, night: str, text: str, verdicts: Sequence[dict]) -> tuple[str, str]:
    """Report and verdicts beside each other, under `out_dir`. Returns both paths."""
    os.makedirs(out_dir, exist_ok=True)
    md = os.path.join(out_dir, f"{night}.md")
    js = os.path.join(out_dir, f"{night}.verdicts.json")
    with open(md, "w", encoding="utf-8") as fh:
        fh.write(text)
    with open(js, "w", encoding="utf-8") as fh:
        fh.write(json.dumps(list(verdicts), indent=1) + "\n")
    return md, js


# ═══ The synthetic night ════════════════════════════════════════════════════════════════════════════

SAMPLE_NIGHT = "2026-11-01"
SAMPLE_DEVICES = [
    Device("ring", "Wellue O2Ring-S", "AA:BB:CC:DD:EE:01"),
    Device("H10", "Polar H10 ABCD1234", "AA:BB:CC:DD:EE:02"),
    Device("Sense", "Polar Sense EFGH5678", "AA:BB:CC:DD:EE:03"),
]


def _sample_sidecar(label: str, n: int = 40) -> Sidecar:
    """A Polar sidecar reading inside the radio band: a 50 ms frame cadence with ±0.2 ms of jitter."""
    deltas = [0.1 * ((i % 5) - 2) for i in range(n)]
    return Sidecar(f"/<root>/captures/{SAMPLE_NIGHT}/{label}_RADIOCLOCK.csv", label, n, "18:10:00", "05:40:00", deltas)


def sample_inputs() -> Inputs:
    """A synthetic clean night: every one of the nine criteria is met, by construction, with a non-empty
    population for each. This is the corpus-free input the suite and the adoption gate run."""
    t0, t1 = night_window(SAMPLE_NIGHT)

    def at(hour: int, minute: int, second: int = 0) -> dt.datetime:
        day = t0.date() if hour >= WINDOW_START_HOUR else t1.date()
        return dt.datetime.combine(day, dt.time(hour, minute, second))

    capture: list[Row] = [
        # The window's own first hour, and the one row with a seconds field: 18:00 is the edge `at`
        # rolls the date on, and a journal stamp is precise to the second.
        (at(18, 20, 30), f"AA:BB:CC:DD:EE:02 {MARK_H10_TIMEOUT}"),
        (at(22, 10), "device AA:BB:CC:DD:EE:02 connected"),
        (at(22, 12), f"{MARK_PULL_OPEN} from AA:BB:CC:DD:EE:01"),
        (at(22, 14), f"AA:BB:CC:DD:EE:01 {MARK_IDLE_OFF} expired"),
        (at(22, 16), f"{MARK_PULL_CLOSE[0]} for AA:BB:CC:DD:EE:01"),
        (at(23, 30), f"AA:BB:CC:DD:EE:02 {MARK_H10_TIMEOUT}"),
        (at(2, 5), f"RTC pushed to host {t1.date():%Y-%m-%d} 02:05:00"),
        (at(3, 40), f"AA:BB:CC:DD:EE:03 {MARK_OFFLINE_OP} started"),
    ]
    system: list[Row] = [
        (at(21, 0), f"systemd[1]: {MARK_DAEMON_START}."),
        (at(23, 58), f"{MARK_UPDATE}[901]: {MARK_UPDATE_LINKS} ring on charger"),
        (at(23, 59), f"{MARK_UPDATE}[901]: daemon restarted on tepna-capture.service"),
    ]
    watchdog = [f"{at(4, 10).isoformat()} FIXING (silent stream: AA:BB:CC:DD:EE:02) — restart"]
    files = [
        FileStat(f"/<root>/captures/{SAMPLE_NIGHT}/ring_SPO2.txt", "ring", 1_200_000, at(5, 42)),
        FileStat(f"/<root>/captures/{SAMPLE_NIGHT}/H10_ECG.txt", "H10", 9_400_000, at(5, 44)),
        FileStat(f"/<root>/captures/{SAMPLE_NIGHT}/Sense_PPG.txt", "Sense", 31_000_000, at(5, 45)),
    ]
    return Inputs(
        night=SAMPLE_NIGHT,
        t0=t0,
        t1=t1,
        devices=list(SAMPLE_DEVICES),
        capture=capture,
        system=system,
        sidecars=[_sample_sidecar("H10"), _sample_sidecar("Sense")],
        files=files,
        watchdog=watchdog,
    )


GATES = tuple(v["gate"] for v, _ in run(sample_inputs()))


# ═══ CLI ════════════════════════════════════════════════════════════════════════════════════════════

USAGE = (
    "usage: nightcheck.py <night> [--root DIR] [--config FILE] [--out DIR]\n"
    "       nightcheck.py --sample <out_dir>\n"
    f"       nightcheck.py --sample-json <{'|'.join(GATES)}>\n"
)
# The usage text is the ONE list of the flags, so a flag that it does not name is a flag nobody reads.
FLAGS = frozenset(re.findall(r"--[a-z-]+", USAGE))


def _parse(args: Sequence[str]) -> tuple[dict[str, str], list[str]]:
    """`--name value` pairs and the positional rest. A tokenizer over one iterator, deliberately not a
    hand-advanced index: CLAUDE.md §🧪 — under the capture-host mutation gate a mutated `while` bound
    TIMES OUT instead of failing, and mutate_diff then refuses rather than deciding the survivor."""
    opts: dict[str, str] = {}
    rest: list[str] = []
    it = iter(args)
    for arg in it:
        if not arg.startswith("--"):
            rest.append(arg)
            continue
        if arg not in FLAGS:
            # `--rooot <dir>` read the default root and exited 0, and the reader took the report for the
            # other folder (row `2026-12-24-nightcheck-accepts-a-flag-it-does-not-know`).
            raise ValueError(f"unknown flag {arg}")
        value = next(it, None)
        if value is None:
            raise ValueError(f"{arg} needs a value")
        opts[arg] = value
    return opts, rest


def main(argv: Sequence[str] | None = None) -> int:
    """Exit 0 when the nine checks ran, whatever they found — a FAIL verdict is a successful run.
    Exit 2 for a usage error or an unreadable night, which is the one case that produced no verdict."""
    args = list(argv if argv is not None else sys.argv[1:])
    try:
        opts, rest = _parse(args)
    except ValueError as exc:
        sys.stderr.write(f"nightcheck: {exc}\n{USAGE}")
        return 2
    if "--sample-json" in opts:
        objs = {v["gate"]: v for v, _ in run(sample_inputs())}
        gate = opts["--sample-json"]
        if gate not in objs:
            sys.stderr.write(f"nightcheck: unknown gate {gate!r}\n{USAGE}")
            return 2
        print(json.dumps(objs[gate], indent=1))
        return 0
    if "--sample" in opts:
        inputs, out_dir = sample_inputs(), opts["--sample"]
    elif len(rest) == 1:
        # THE DATE HAS ITS OWN CHECK. With `collect` inside this `try`, each `ValueError` of a reader was
        # reported as a bad date.
        try:
            night_window(rest[0])
        except ValueError as exc:
            sys.stderr.write(f"nightcheck: {rest[0]!r} is not a night date: {exc}\n{USAGE}")
            return 2
        inputs = collect(
            rest[0],
            root=opts.get("--root", DEFAULT_ROOT),
            config=opts.get("--config", DEFAULT_CONFIG),
        )
        out_dir = os.path.expanduser(opts.get("--out", DEFAULT_OUT))
    else:
        sys.stderr.write(USAGE)
        return 2
    checks = run(inputs)
    md, js = write_out(out_dir, inputs.night, report(inputs, checks, checks[0][0]["at"]), [v for v, _ in checks])
    print(md)
    print(js)
    return 0


if __name__ == "__main__":  # pragma: no cover - exercised by running the module
    raise SystemExit(main())
