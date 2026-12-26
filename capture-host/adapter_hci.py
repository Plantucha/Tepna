# tepna-capture — adapter_hci.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""A radio that stops answering HCI is REPORTED — residue `2026-09-11-dead-adapter-goes-unnoticed`.

On 2026-09-11 the pinned radio wedged at 19:23 and the box said nothing for nineteen minutes: the kernel
flag still read `UP RUNNING`, the watchdog's first sign came at 19:42, and no artifact — no file, no
status key, no verdict — ever said "this radio did not answer". Detection has since been wired for the
PINNED radio (`capture._adapter_responds`, an HCI_Read_Local_Version_Information round trip every watchdog
poll, feeding `classify_adapter_health`), but its result went into a classifier and a log line and
nowhere a reader could find it, and it was asked of one radio on a box that runs four.

This module is the REPORT half, and only that. The watchdog probes EVERY enumerated radio each poll and
appends one row per radio to `ADAPTERHCI.csv` at the capture root (the `WEDGEFIRE.csv` shape: append-only,
never raises); the nightly QC tick turns the night's rows into one `tepna.verdict/1` object
(`ADAPTERHCI-VERDICT.json`, gate `adapter-hci`) beside the other two. Nothing here resets a radio: the
existing recovery ladder acts on the pinned radio as before, and an automatic reset of any OTHER
production radio is a deploy-grade action for the owner, not a code decision.

THE DETECTION RULE, PRE-STATED (2026-09-22, before the journal was measured):

  · one probe = `capture._adapter_responds(hci)` — the HCI round trip, bounded at 6 s. True answered ·
    False did not (a timeout or a non-zero exit against a named radio) · None undeterminable (no
    `hciconfig`, unparseable output) — None is never a verdict, in either direction.
  · a radio is DEAD FOR A POLL iff its probe is False.
  · the night's verdict, per radio, keys on the LONGEST RUN of consecutive False polls:
      run ≥ 2  → FAIL      (a wedge persists; two polls is two minutes at the default interval, the same
                            hysteresis `grace_checks` gives the recovery ladder)
      run == 1 → SHORTFALL (an isolated miss — the headline held, a named radio missed once; reported,
                            not convicted: one slow poll on a loaded box is not a wedge)
      every determinable probe True → PASS
  · THE SECOND WITNESS, pre-stated 2026-12-24 (Tern #24191, before any night held it): `bluez_lists`, what
    BlueZ says of the radio at that poll. On 2026-12-24 a half attach left a radio that answered each
    probe and that BlueZ did not list, so no sensor could connect on it and this verdict read PASS.
    False takes the SAME rule on its own run: ≥ 2 → FAIL, 1 → SHORTFALL. None (BlueZ gave no answer, or
    a row from before the column) is never a verdict. The two witnesses never join into one run.
  · ADDED 2026-12-22 (board #19406, U24-4): a run does not continue across a hole. Two False probes
    more than `RUN_BREAK_MS` apart are two runs: nobody probed the radio between them, or it was off
    the bus, and a wedge that nobody observed is not a wedge that persisted.
  · CHANGED 2026-12-24 (board #23573, B2): that limit follows the poll interval of the night, five polls,
    and it is never less than `RUN_BREAK_MS`. The interval can be set to 600 s, and with a fixed limit of
    300 s each poll of a dead radio was then an isolated miss.
  · population = radios enumerated during the night (eligible); checked = radios with ≥ 1 determinable
    probe; excluded = radios whose every probe was None. eligible > 0 with checked == 0 → UNKNOWN; no
    rows in the night's window → NOT_RUN (the sidecar predates the night, or the watchdog never ran).

MEASURED AFTER STATING IT (vigil, 2026-09-22, read-only): the rule cannot be evaluated on the journal,
because the probe's per-poll result was never journalled — that absence is the defect this file closes.
The proxies: kernel `tx timeout` / `-110` lines for any hci = 0 in the 5 days the kernel journal
retains (2026-09-17 → 09-22; the 09-11 episode predates it); daemon `watchdog: wedge sign` lines = 55
over 2026-08-10 → 09-15, of which 50 are device-side phantom links and 4 carry `pinned adapter
DOWN/not-found` (09-07 22:17, and 09-11 19:42 · 19:43 · 19:44 — the residue's episode, seen 19 min
late). The rate the rule will report is therefore unmeasured until the sidecar has nights in it.
"""

from __future__ import annotations

import os

import torn_tail
import verdict as VD

GATE = "adapter-hci"
CRITERION = {"name": "consecutive_unanswered_polls", "threshold": 1, "unit": "polls", "direction": "lte"}
# The same limit for the second witness. It is named only when BlueZ alone caused the status, so a verdict never
# cites a run that its own result does not hold, and the series of the name above stays whole (Tern #24270).
UNLISTED_CRITERION = {**CRITERION, "name": "consecutive_unlisted_polls"}
FILE_NAME = "ADAPTERHCI.csv"
VERDICT_NAME = "ADAPTERHCI-VERDICT.json"
HEADER = "probed_ms;hci;mac;pinned;up;responds;probe_ms;bluez_lists"
OLD_FIELDS = 7  # a row from before `bluez_lists` (2026-12-24); it reads None there
TOOL = "capture-host/adapter_hci.py"


def _tri(v) -> str:
    return "" if v is None else ("1" if v else "0")


def _untri(s: str):
    """The inverse of `_tri`. An unknown text is None: a damaged field is no answer, in either direction."""
    return {"1": True, "0": False}.get(s)


def row(
    probed_ms: float, hci: str, mac: str, pinned: bool, up, responds, probe_ms: float | None, bluez_lists=None
) -> str:
    """One CSV row. `up`, `responds` and `bluez_lists` are tri-state and an undeterminable one is EMPTY, never 0
    (§∅ — absence is not a number). `probe_ms` is empty too when this row timed no probe."""
    return ";".join(
        [
            str(int(probed_ms)),
            hci,
            (mac or "").upper(),
            "1" if pinned else "0",
            _tri(up),
            _tri(responds),
            "" if probe_ms is None else str(int(probe_ms)),
            _tri(bluez_lists),
        ]
    )


def parse_row(line: str) -> dict | None:
    """The inverse of `row`; None for the header, a blank, or a malformed line (a torn last line on a
    live file must not take the night's verdict down with it)."""
    parts = line.rstrip("\n").split(";")
    if len(parts) not in (OLD_FIELDS, OLD_FIELDS + 1):
        return None  # a header has as many fields as its rows: its `probed_ms` fails the int() below
    if len(parts) > OLD_FIELDS and parts[OLD_FIELDS] not in ("", "0", "1"):
        return None  # torn or fused; read as a tri-state it would say "not listed"
    try:
        return {
            "probed_ms": int(parts[0]),
            "hci": parts[1],
            "mac": parts[2].upper(),
            "pinned": parts[3] == "1",
            "up": _untri(parts[4]),
            "responds": _untri(parts[5]),
            "probe_ms": None if parts[6] == "" else int(parts[6]),
            "bluez_lists": _untri(parts[OLD_FIELDS]) if len(parts) > OLD_FIELDS else None,
        }
    except ValueError:
        return None


def _header_owed(path: str) -> bool:
    """True when the last line of `path` has another number of fields than `HEADER`. The rows of an older
    build stay as they are, and the new header goes in once, below them. Call it after the cut."""
    with open(path, "rb") as fh:
        fh.seek(max(0, os.path.getsize(path) - 512))  # a row is about 60 bytes
        return fh.read().splitlines()[-1].count(b";") != HEADER.count(";")


def append_rows(root: str, rows: list[str], log=None) -> bool:
    """Append to `<root>/ADAPTERHCI.csv`, header on first write and after a change of the columns. NEVER
    raises — a record about a radio must not become a second failure while one is wedged. No root, no journal (a relative path would
    land wherever the daemon runs; `_wedge_fire_record` learned the same)."""
    if not root or not rows:
        return False
    try:
        path = os.path.join(root, FILE_NAME)
        # a torn last row must not fuse with the next one
        new = not torn_tail.cut_torn_tail(path) or _header_owed(path)
        with open(path, "a", encoding="utf-8") as fh:
            if new:
                fh.write(HEADER + "\n")
            for r in rows:
                fh.write(r + "\n")
        return True
    except OSError:
        if log is not None:
            log.warning("could not append %s — the probe still happened", FILE_NAME, exc_info=True)
        return False


def read_rows(root: str, start_ms: int, end_ms: int) -> list[dict]:
    """The rows probed within [start_ms, end_ms]; [] when the file is absent."""
    path = os.path.join(root, FILE_NAME)
    if not os.path.isfile(path):
        return []
    out = []
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            r = parse_row(line)
            if r is not None and start_ms <= r["probed_ms"] <= end_ms:
                out.append(r)
    return out


#: Two False probes further apart than this are two runs. Five polls at the 60 s interval that the rule
#: text names: a few undeterminable polls between two misses keep the run, a hole of hours does not.
RUN_BREAK_MS = 300_000
#: The same five polls at the longest interval that the settings permit (`watchdog.interval_sec` ≤ 600). A
#: night with few polls and a long hole must not make the hole its own interval.
RUN_BREAK_MAX_MS = 3_000_000
RUN_BREAK_POLLS = 5
#: Below this count of gaps, the interval of the night is not known.
MIN_GAPS = 3


def run_break_ms(times: "list[list]") -> float:
    """The limit of one night, from the median gap between the polls of each radio. PURE. The rows carry no
    interval, and the config of today is not evidence of the config of that night."""
    gaps = sorted(b - a for t in times for a, b in zip(t, t[1:]))
    if len(gaps) < MIN_GAPS:
        return RUN_BREAK_MS
    return min(max(RUN_BREAK_MS, RUN_BREAK_POLLS * gaps[len(gaps) // 2]), RUN_BREAK_MAX_MS)


def _runs(flags: list, at_ms: "list | None" = None, break_ms: float = RUN_BREAK_MS) -> tuple[int, int, int]:
    """Over a radio's probes in time order: (longest run of False, number of isolated single-False runs,
    total False). None is skipped — an undeterminable probe neither extends nor breaks a run. `at_ms`
    holds the time of each probe: a False more than `break_ms` after the False before it starts a
    new run. With no `at_ms` the probes count as adjacent in time."""
    times = at_ms if at_ms is not None else [0.0] * len(flags)
    longest = cur = isolated = total = 0
    last_ms = 0.0
    for i, f in enumerate(flags):
        if f is None:
            continue
        if f is False:
            if cur and times[i] - last_ms > break_ms:
                isolated += cur == 1
                cur = 0
            last_ms = times[i]
            cur += 1
            total += 1
            longest = max(longest, cur)
        else:
            if cur == 1:
                isolated += 1
            cur = 0
    if cur == 1:
        isolated += 1
    return longest, isolated, total


#: THE SNIFFER'S STATE IS PART OF THIS REPORT — residue `2026-09-25-adapterhci-cannot-express-inert-sniffer`.
#: This verdict enumerated four healthy radios and said PASS while being structurally unable to say that
#: NO radio sniffs. A reader had to open `BLE-SNIFFER-DUTY-CYCLE`'s status line, at its END, to learn that
#: the silence is an owner decision rather than a wedge — and a reversal would have changed nothing here
#: either. So the block below travels with the verdict.
#:
#: WHAT THIS SIDECAR CAN AND CANNOT SEE, because the asymmetry decides the fields. The nRF sniffer image
#: presents no HCI controller, so a radio carrying it is invisible to an HCI probe BY CONSTRUCTION: this
#: file can never count sniffer-capable radios, and a field claiming to would read 0 for "none flashed"
#: and 0 for "cannot see". What it CAN say is the converse — every radio it enumerates that answered a
#: probe runs a firmware that presents an HCI controller, which the sniffer image does not. Both nRF
#: dongles were reflashed to the HCI-UART image on 2026-09-09 (Wren, 2026-09-18, recorded in the brief
#: below), so on this box that converse covers every radio, and a re-flash shows up as a radio LEAVING
#: this enumeration rather than as a changed field.
SNIFF_UNIT = "tepna-sniff.timer"

#: The recorded owner decision, cited rather than restated: `briefs/BLE-SNIFFER-DUTY-CYCLE-2026-09-07-BRIEF.md`
#: status line — *"PARKED ON AN OWNER DECISION — D2, 2026-09-19: leave the sniffer INERT. No re-flash, no
#: retirement; the timer stays installed and disabled and the dongles keep the HCI-UART image."*
SNIFF_DECISION = {"id": "D2", "at": "2026-09-19", "doc": "briefs/BLE-SNIFFER-DUTY-CYCLE-2026-09-07-BRIEF.md"}


def sniffer_block(enabled=None, active=None, radios_on_hci=None) -> dict:
    """The sniffer's state beside the radios' health. PURE.

    THE RULE, PRE-STATED. `enabled` and `active` are the timer's two systemd facts, each True, False or
    None for unread:

      · either True            -> `armed`   (something intends to sniff; D2 says nothing should)
      · both False             -> `inert`   (the decision, holding)
      · otherwise              -> `unknown` + a named reason

    `unknown` is never `inert`. An unread timer and a disabled timer are different facts, and only one of
    them is evidence that the decision holds (CLAUDE.md ABSENCE IS NULL). That is why the reader below
    returns None on failure rather than False.

    ⚠️ This paragraph used to name `link_guard.daemon_holds_link` as the counter-example, "whose
    False means 'proceed' rather than 'disabled'". That was an accurate reading of a DEFECT, not of a
    ruling: the same CLAUDE.md rule cited one line above argued against it the whole time. That
    function is now tri-state too, so the contrast is gone and the two readers agree."""
    if enabled is True or active is True:
        state, why = "armed", None
    elif enabled is False and active is False:
        state, why = "inert", None
    else:
        state = "unknown"
        why = (
            f"the timer's state was not read (enabled={enabled!r}, active={active!r}) — an unread timer "
            f"is not a disabled one, so this says nothing about whether {SNIFF_DECISION['id']} still holds"
        )
    return {
        "unit": SNIFF_UNIT,
        "state": state,
        "enabled": enabled,
        "active": active,
        "radios_on_hci": radios_on_hci,
        "decision": dict(SNIFF_DECISION),
        "why": why,
    }


def sniffer_timer(unit: str = SNIFF_UNIT, run=None) -> tuple:
    """`(enabled, active)` for the sniffer timer, each True, False or None for unread. NOT pure.

    None on any failure — no systemd, no such unit, a timeout, a non-zero exit that is not one of
    systemd's own answers. `is-enabled` exits non-zero for `disabled`, so the exit code is never the
    answer here; the word on stdout is."""
    import subprocess

    runner = run or (lambda argv: subprocess.run(argv, capture_output=True, text=True, timeout=10))
    # Tri-state per verb, and the annotation says so: True, False, or None for a word this function
    # could not read. A `list[bool]` would be the hint's plausible completion and the wrong type.
    out: list[bool | None] = []
    for verb, words in (("is-enabled", ("enabled", "disabled")), ("is-active", ("active", "inactive"))):
        try:
            said = runner(["systemctl", verb, unit]).stdout.strip()
        except Exception:  # noqa: BLE001 — no systemd / not on the box / a timeout
            out.append(None)
            continue
        out.append(True if said == words[0] else (False if said == words[1] else None))
    return (out[0], out[1])


def verdict_object(
    rows: list[dict], *, night: str = "<night>", root: str = "<root>", sniff_enabled=None, sniff_active=None
) -> dict:
    """The pre-stated rule over the night's rows, and the sniffer's state beside it. PURE.

    The sniffer block rides in `result` and NEVER moves `status`: the radios' health is what this gate
    decides, and an inert sniffer is a recorded decision rather than a defect. A night with no rows stays
    NOT_RUN with no `result` at all, so the block appears only where there was something to report."""
    ev = [TOOL, os.path.join(root, FILE_NAME), night]
    by_mac: dict[str, list[dict]] = {}
    unenumerated = 0
    # THE MAC THAT EACH hciN CARRIED THIS NIGHT (board #19406, U24 N6). A poll that read no MAC for a
    # radio used to open a second radio under its hci name, so one radio became two in `eligible`.
    macs_of: dict[str, set] = {}
    for r in rows:
        if r["mac"] and r["hci"]:
            macs_of.setdefault(r["hci"], set()).add(r["mac"])
    for r in sorted(rows, key=lambda r: r["probed_ms"]):
        if not r["mac"] and not r["hci"]:
            # The capture writes this marker for a poll with no radio list (L3, Tern batch 32). It is
            # no radio, so it is counted apart and joins no population.
            unenumerated += 1
            continue
        # A radio with no addressable MAC is keyed by its hci name, so two of them stay two (L2). A row
        # with no MAC joins a MAC only when its hci name carried exactly ONE MAC this night: with two
        # (a re-enumeration) nothing says which radio the row is, so it stays apart.
        known = macs_of.get(r["hci"], ())
        by_mac.setdefault(r["mac"] or (min(known) if len(known) == 1 else r["hci"]), []).append(r)
    if not by_mac:
        return VD.make(
            gate=GATE,
            status="NOT_RUN",
            population={"checked": 0, "eligible": 0, "excluded": 0},
            criterion=CRITERION,
            result=None,
            evidence=ev,
            tool=TOOL,
            reason=(
                f"{unenumerated} poll(s) fall in the night's window, and none obtained a radio list"
                if unenumerated
                else f"no HCI probe rows fall in the night's window ({FILE_NAME} absent, or the watchdog did not run)"
            ),
        )
    limit = run_break_ms([[r["probed_ms"] for r in rs] for rs in by_mac.values()])
    per: dict[str, dict] = {}
    for mac, rs in by_mac.items():
        flags = [r["responds"] for r in rs]
        longest, isolated, total = _runs(flags, [r["probed_ms"] for r in rs], limit)
        det = [r for r in rs if r["responds"] is not None]
        unanswered = [r for r in rs if r["responds"] is False]
        asked = [r for r in rs if r.get("bluez_lists") is not None]
        unlisted = [r for r in asked if r["bluez_lists"] is False]
        gone_run, gone_once, _ = _runs([r["bluez_lists"] for r in asked], [r["probed_ms"] for r in asked])
        # THE LAST POLL THAT FOUND IT NAMES IT, not simply the last poll. A radio that LEAVES the bus
        # mid-night ends on rows whose `hci` is empty by construction (`capture._record_adapter_hci`
        # writes the configured MAC with no hciN), and reading `rs[-1]` there would drop the name the
        # earlier polls measured. Re-enumeration between two present polls still wins, as before.
        per[mac] = {
            "hci": next((r["hci"] for r in reversed(rs) if r["hci"]), ""),
            "pinned": any(r["pinned"] for r in rs),
            "polls": len(rs),
            # Polls at which the radio was not on the bus at all. Derived from the rows, no new column:
            # an empty `hci` is the absence, and it is why `determinable` can sit below `polls` without
            # a single unanswered probe. It moves NO status — a radio that was gone did not fail a probe
            # it was never asked (§∅), and reduced coverage annotates.
            "absent_polls": sum(1 for r in rs if not r["hci"]),
            "determinable": len(det),
            "unanswered": total,
            "longest_run": longest,
            "isolated_misses": isolated,
            "first_unanswered_ms": unanswered[0]["probed_ms"] if unanswered else None,
            "last_unanswered_ms": unanswered[-1]["probed_ms"] if unanswered else None,
            # What BlueZ said. ∅ With no answer from BlueZ all night, the counts are None and never 0.
            "bluez_polls": len(asked),
            "unlisted": len(unlisted) if asked else None,
            "longest_unlisted_run": gone_run if asked else None,
            "isolated_unlisted": gone_once if asked else None,
            "first_unlisted_ms": unlisted[0]["probed_ms"] if unlisted else None,
            "last_unlisted_ms": unlisted[-1]["probed_ms"] if unlisted else None,
        }
    # A radio that BlueZ did not list was examined, also when no probe of it was determinable: the verdict
    # can name it, so it is in the population.
    checked = sum(1 for p in per.values() if p["determinable"] > 0 or p["unlisted"])
    pop = {"checked": checked, "eligible": len(per), "excluded": len(per) - checked}
    # Radios that ANSWERED at least once, not radios with a determinable probe: an all-False radio is
    # determinable and answered nothing, so counting it here would claim an HCI image it never showed.
    answered = sum(1 for p in per.values() if p["determinable"] > p["unanswered"])
    result = {
        "radios": per,
        "polls": len(rows) - unenumerated,
        "unenumerated_polls": unenumerated,
        "run_break_ms": limit,
        "sniffer": sniffer_block(sniff_enabled, sniff_active, radios_on_hci=answered),
    }
    if checked == 0:
        # 🔴 NAME THE CAUSE THE ROWS SHOW. `determinable` reads 0 for two different reasons, and the
        # old text asserted one of them for both: `hciconfig` answered nothing all night, OR the
        # radio was NOT ON THE BUS to be asked. The rows tell them apart with no new column —
        # `absent_polls == polls` means every poll resolved no `hciN` at all (Tern batch 32 row H1).
        # Blaming the tool for an absent radio sends a reader to the wrong box: one is a host with
        # no bluez, the other is a radio to go and plug back in.
        gone = sorted(m for m, p in per.items() if p["absent_polls"] == p["polls"])
        named = ", ".join(f"{m}{' (pinned)' if per[m]['pinned'] else ''}" for m in gone)
        return VD.make(
            gate=GATE,
            status="UNKNOWN",
            population=pop,
            criterion=CRITERION,
            result=result,
            evidence=ev,
            tool=TOOL,
            reason=f"{len(per)} radio(s) probed {len(rows) - unenumerated} time(s) and no probe was determinable — "
            + (
                f"{named} absent from the bus at every poll, so no probe reached a controller"
                if gone
                else "hciconfig absent or unparseable all night"
            ),
        )
    dead = {m: p for m, p in per.items() if p["longest_run"] >= 2}
    missed = {m: p for m, p in per.items() if p["longest_run"] == 1}
    gone_from_bluez = {
        m: p for m, p in per.items() if p["longest_unlisted_run"] is not None and p["longest_unlisted_run"] >= 2
    }
    gone_once_from_bluez = {m: p for m, p in per.items() if p["longest_unlisted_run"] == 1}

    def _name(m, p):
        return f"{p['hci']} {m}{' (pinned)' if p['pinned'] else ''}"

    if dead or gone_from_bluez:
        return VD.make(
            gate=GATE,
            status="FAIL",
            population=pop,
            criterion=CRITERION if dead else UNLISTED_CRITERION,
            result=result,
            evidence=ev,
            tool=TOOL,
            reason="; ".join(
                [
                    f"{_name(m, p)}: {p['unanswered']} of {p['determinable']} polls unanswered, "
                    f"longest run {p['longest_run']}, first at {p['first_unanswered_ms']} ms, last at "
                    f"{p['last_unanswered_ms']} ms"
                    for m, p in dead.items()
                ]
                + [
                    f"{_name(m, p)}: not listed by BlueZ at {p['unlisted']} of {p['bluez_polls']} polls, "
                    f"longest run {p['longest_unlisted_run']}, first at {p['first_unlisted_ms']} ms, last at "
                    f"{p['last_unlisted_ms']} ms"
                    for m, p in gone_from_bluez.items()
                ]
            ),
        )
    if missed or gone_once_from_bluez:
        return VD.make(
            gate=GATE,
            status="SHORTFALL",
            population=pop,
            criterion=CRITERION if missed else UNLISTED_CRITERION,
            result=result,
            evidence=ev,
            tool=TOOL,
            reason="; ".join(
                [
                    f"{_name(m, p)}: {p['isolated_misses']} isolated unanswered poll(s) of {p['determinable']}"
                    for m, p in missed.items()
                ]
                + [
                    f"{_name(m, p)}: not listed by BlueZ at {p['isolated_unlisted']} isolated poll(s) of "
                    f"{p['bluez_polls']}"
                    for m, p in gone_once_from_bluez.items()
                ]
            ),
        )
    return VD.make(
        gate=GATE,
        status="PASS",
        population=pop,
        criterion=CRITERION,
        result=result,
        evidence=ev,
        tool=TOOL,
        reason=None,
    )


def verdict_sample() -> dict:
    """The object the adoption gate reads: a synthetic night on which one radio missed once."""
    rows = [
        parse_row(row(1_700_000_000_000 + i * 60_000, "hci0", "AA:BB:CC:DD:E0:24", True, True, i != 7, 12))
        for i in range(10)
    ]
    rows += [
        parse_row(row(1_700_000_000_000 + i * 60_000, "hci1", "AA:BB:CC:DD:E0:33", False, True, True, 9))
        for i in range(10)
    ]
    return verdict_object([r for r in rows if r], night="<synthetic>", root="<synthetic>")


if __name__ == "__main__":
    import json
    import sys

    if sys.argv[1:] == ["--verdict-sample"]:
        print(json.dumps(verdict_sample(), indent=1))
        sys.exit(0)
    sys.exit(
        "adapter_hci: a library — the watchdog writes the rows, nightqc writes the verdict; --verdict-sample prints a sample"
    )
