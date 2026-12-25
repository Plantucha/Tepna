# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""qc_child — the night-QC work that runs OFF the daemon's own process.

`capture._qc_offload` sends one of these functions to a spawned child, so each is a module-level
function with no daemon state: it takes paths and plain data, returns plain data, and logs nothing. A
child has no handlers for this package's logger, so every reason it finds TRAVELS BACK as a value and
the parent is the only thing that writes to the journal.

🔴 WHY ONE FUNCTION PER POLL AND NOT ONE PER CALL. `capture.py` records the measurement beside
`qc_poller`: a SECOND `_qc_offload` in the same poll wedged `check.sh` twice at 98 %, with all 24 xdist
workers idle and the controller in `futex_do_wait`, because several poller tests freeze
`time.monotonic` and a spawn pool's deadlines never elapse under a constant clock. So the shape here is
one entry point per poller, carrying every expensive call that poll makes — the child count per poll
stays at one, and what moves out of the parent is the work.

What that work costs in the PARENT, measured, is why it moves:
  · `nightqc.summarize` — 51 s of pure-Python CPU per poll by dawn (vigil 2026-09-23); already a child.
  · `loss_audit.wear_by_device` — 6.9 s of GIL per poll on the 794 MB 2026-09-23 night (H10 5.0 s,
    Verity 1.9 s), and ~50 MB of arena retention over 4 repeats that `mallinfo2` cannot see
    (`ext:wren-pr/to-kestrel-rss.md`, vigil 2026-10-12).
  · `loss_audit.write_night` + `solid_night.write_night` — +311..+605 MB peak per night (vigil
    2026-10-12), which the parent kept for the rest of its life.
A child's peak returns to the kernel when the child exits. That is the whole claim of this module.
"""

import ctypes
import os
import platform
import time
import traceback
from typing import Any

import loss_audit
import nightqc
import solid_night
import stitch_31d


def peak_kb(status_path: str = "/proc/self/status") -> int | None:
    """This process's `VmHWM` in kB, or `None` when the file or the key is unreadable (§∅).

    The parser is local because a child must not import `capture`."""
    try:
        with open(status_path, encoding="utf-8") as fh:
            for line in fh:
                k, _, rest = line.partition(":")
                if k == "VmHWM":
                    parts = rest.split()
                    if len(parts) == 2 and parts[1] == "kB" and parts[0].isdigit():
                        return int(parts[0])
                    return None
    except OSError:
        return None
    return None


def measured(fn: Any, *args: Any) -> tuple:
    """`(fn(*args), peak_kb())`: the scan's result and the peak of the child that ran it.

    A spawned child is fresh, so its `VmHWM` is the scan's own peak plus the interpreter it started."""
    return fn(*args), peak_kb()


#: `ioprio_set(2)` by architecture. Python has no wrapper, and the number differs per architecture, so an
#: unlisted one is not guessed: the child keeps the default disk class and says so in the return value.
_IOPRIO_SET_NR = {"x86_64": 251, "aarch64": 30}
#: IOPRIO_CLASS_IDLE (3) in the class bits (13 and up): disk time only when no other process asks.
#: mq-deadline, the scheduler on vigil's disk, honours the class.
_IOPRIO_IDLE = 3 << 13
_IOPRIO_WHO_PROCESS = 1


def lower_priority(machine: "str | None" = None, libc: Any = None) -> dict:
    """The child's initializer: lowest CPU priority and the IDLE disk class, before any work runs.

    🔴 WHY. A child's memory leaves with the child, but its disk and CPU load land on the box while it
    runs, and the box is the capture host. On vigil 2026-10-19 three PASS verdicts each stitched 19 GB
    in this child while devices recorded, the disk queue held the capture files' fsyncs for up to
    1.9 s, and the daemon's event loop stalled 15.7, 25.1 and 25.4 s. The recording is the tenant this
    box exists for; a verdict that lands a minute later costs nothing.

    Returns `{"nice": <new niceness> | None, "ioprio": "idle" | None}`. `None` is "not applied", never a
    default: a refused call and an unknown architecture both leave the child at the inherited priority."""
    out: dict = {"nice": None, "ioprio": None}
    try:
        out["nice"] = os.nice(19)
    except OSError:
        pass  # refused: the child runs at the inherited niceness
    nr = _IOPRIO_SET_NR.get(machine if machine is not None else platform.machine())
    if nr is not None:
        try:
            lib = libc if libc is not None else ctypes.CDLL(None, use_errno=True)
            if lib.syscall(nr, _IOPRIO_WHO_PROCESS, 0, _IOPRIO_IDLE) == 0:
                out["ioprio"] = "idle"
        except (OSError, AttributeError):
            pass  # no libc syscall entry here: the inherited disk class stands
    return out


def scan_night(night_dir: str, devices: list) -> dict:
    """The CURRENT night's two expensive scans, in one call: the QC summary and the wear ends.

    Returns `{"summary": …, "wear": …, "wear_reason": …}`. Nothing is composed here — `attach_wear` is
    pure and cheap, so it stays in the parent beside the boundary check that refuses a summary which is
    not a dict. A child that attached first would have to make that same judgement a second time.

    §∅: a wear scan that raises returns `wear = None` WITH a reason, never an empty dict. The two are
    not the same answer — `{}` would say "no device was worn" to a consumer reading per-device ends."""
    summ = nightqc.summarize(night_dir, devices)
    try:
        wear: Any = loss_audit.wear_by_device(night_dir, devices)
        reason = None
    except Exception as e:  # noqa: BLE001 — a wear scan is a REPORT, not the QC; the parent logs this
        wear, reason = None, f"{type(e).__name__}: {e}"
    return {"summary": summ, "wear": wear, "wear_reason": reason}


def compose_due(night_dir: str) -> bool:
    """True when SOLID-NIGHT §2's trigger is pending for this night: an audit exists beside it and no
    verdict newer than that audit.

    ONE definition, two callers, and they are not interchangeable in time. The parent asks BEFORE the
    poll's child, to decide whether there is any work at all; `audit_and_compose` asks AFTER each audit,
    because the audit is what moves the mtime this reads. A second copy of the rule would be two rules
    the day one of them is edited.

    EACH STAT ANSWERS ONCE AND NEVER RAISES (Shrike report 849 F1). An exists-then-stat pair races a
    mover (the archive, the sealer, the pruner): a file gone between the two raised out of the child
    and lost every row the batch had already computed. One stat per file, its failure read as absent."""
    try:
        audited = os.path.getmtime(os.path.join(night_dir, loss_audit.VERDICT_NAME))
    except OSError:
        return False  # no audit on disk: nothing to compose over
    try:
        return os.path.getmtime(os.path.join(night_dir, solid_night.VERDICT_NAME)) < audited
    except OSError:
        return True  # no verdict yet beside the audit


def audit_and_compose(
    jobs: list,
    devices: list,
    nights: list,
    active: set,
    commit: Any,
    stitched_dir: str | None = None,
    captures_dir: str | None = None,
) -> list:
    """Every SETTLED night's loss audit and SOLID-NIGHT verdict for one poll, in one call.

    The parent decides eligibility (settled, data newer than the audit, the re-judge budget) because
    those decisions are stats and a budget it carries between polls. This runs what those decisions
    cost. Each job is `{"dir", "night", "audit", "why"}`; each result carries only the PROJECTIONS the
    parent publishes, never the verdict objects — the objects are what the memory figure above is made
    of, and pickling them back would undo the move.

    Two failure shapes, each matching what the parent did when this ran in-process:
      · an audit that raises STOPS the batch (`loss_error`), because the poll did; the nights already
        done are returned so their STATUS still lands. The failing result names the nights queued
        behind it in `skipped` (API sweep, 2026-12-14, the re-judge queue): before, they left no
        result and no log line, so a head that raised every poll hid every night behind it.
      · a verdict that cannot be composed is this night's failure alone (`solid_error`), and the audit
        beside it stands.
    A traceback is returned as TEXT: the parent logs it, and an exception pickled across a spawn
    boundary can fail to unpickle for reasons that have nothing to do with the night.

    `stitched_dir` is where the 31-day stitch writes, already resolved by the parent from
    `qc.stitch_dir` (`stitch_31d.stitch_dir_from_cfg`). The parent resolves it because reading a config
    file here would break this module's one promise: a child takes paths and plain data. `None` keeps
    the derivation this function has always used, `<root>/stitched` over the night's own path, so a
    caller that passes nothing stitches where it did before.

    THE NEWEST NIGHT CAN HAVE A SECOND ROW, after the rows of the jobs: see `_recount`.

    AT MOST ONE STITCH, AT THE END OF THE BATCH, when `stitch_31d.stitch_due` says that the outputs are not
    those of the solid nights on disk. Its row is `{"stitch": {...}}` and names no night, because the outputs
    are those of the whole window. `captures_dir` lets a poll with no job stitch too: a run that failed is
    tried again with no new night. `None` takes it from the first job."""
    out: list = []
    composed = False
    for i, job in enumerate(jobs):
        nd = job["dir"]
        res: dict = {
            "night": job["night"],
            "loss": None,
            "solid": None,
            "loss_error": None,
            "solid_error": None,
            "skipped": None,  # None unless this night's audit stopped the batch
        }
        if job["audit"]:
            try:
                obj = loss_audit.write_night(nd, devices, commit=commit)
            except Exception:  # noqa: BLE001 — one bad night is logged by the parent, not raised here
                res["loss_error"] = traceback.format_exc()
                res["skipped"] = [j["night"] for j in jobs[i + 1 :]]
                out.append(res)
                break
            res["loss"] = {
                "status": obj["status"],
                "at": obj["at"],
                "daemon_caused_min": (obj.get("result") or {}).get("daemon_caused_min"),
                "reason": obj.get("reason"),
            }
        # §2's gate, re-read HERE because the audit above is what moves it: the verdict follows the
        # audit, so the parent's own answer to this question is stale by the time the audit has run.
        if not compose_due(nd):
            out.append(res)
            continue
        try:
            obj2, run = solid_night.write_night(
                nd, devices, nights=nights, active=active, commit=commit, reason=job["why"]
            )
        except Exception:  # noqa: BLE001 — one night's verdict must not stop the batch
            res["solid_error"] = traceback.format_exc()
            out.append(res)
            continue
        res["solid"] = _solid_row(obj2, run)
        composed = composed or obj2["status"] == "PASS"
        out.append(res)
    if captures_dir is None and jobs:
        captures_dir = os.path.dirname(jobs[0]["dir"])
    if captures_dir is not None:
        out += _recount(out, nights, active, captures_dir)
        out += _stitch(captures_dir, stitched_dir or stitch_31d.stitch_dir(os.path.dirname(captures_dir)), composed)
    return out


def _recount(done: list, nights: list, active: set, captures_dir: str) -> list:
    """The row of the newest judged night when its run is old after this batch, or no row.

    The batch judges the newest night first, so an older verdict that changed after it leaves its run old.
    The row has the shape of a judged night, so the parent publishes it as one. Its announcement is latched
    by night and status, so the same verdict is not sent twice."""
    if not any(r["solid"] for r in done):
        return []
    row: dict = {"loss": None, "loss_error": None, "solid": None, "solid_error": None, "skipped": None}
    try:
        got = solid_night.recount_run(captures_dir, nights, active)
    except Exception:  # noqa: BLE001 — a run that does not count must not lose the rows of the batch
        return [{"night": max(r["night"] for r in done), **row, "solid_error": traceback.format_exc()}]
    if got is None:
        return []
    night, obj, run = got
    row["solid"] = _solid_row(obj, run)
    return [{"night": night, **row}]


def _solid_row(obj: dict, run: dict) -> dict:
    """What the parent publishes of one verdict: never the object itself."""
    return {
        "status": obj["status"],
        "reason": obj["reason"],
        "statement": run["statement"],
        "solid": run["solid"],
        "exit": run["exit"],
    }


def _stitch(captures_dir: str, stitched_dir: str, composed: bool) -> list:
    """The stitch row of one batch, or no row when the outputs are current.

    The stitch runs here, off the daemon's process; the server-side compute runs later, through
    `tools/stitch-31d-run.mjs`. A failure is a value and never a raise, because the verdicts of the batch stand.
    The parent logs it and shows it on the status card."""
    try:
        if not stitch_31d.stitch_due(captures_dir, stitched_dir, time.time(), composed):
            return []
        manifests = stitch_31d.stitch_31d(captures_dir, stitched_dir)
    except Exception as e:  # noqa: BLE001 — stitch is best-effort; the verdicts stand
        return [{"stitch": {"ok": False, "error": f"{type(e).__name__}: {e}"}}]
    return [{"stitch": {"ok": True, "tools": sorted(manifests)}}]


def _verdict_sample(commit=None, at=None):
    """The `--verdict-sample` object the adoption gate reads, built and validated by `verdict.make`."""
    import json as _json

    import verdict as VD

    return _json.dumps(
        VD.make(
            gate="qc-child-stitch-hook",
            status="PASS",
            population={"checked": 1, "eligible": 1, "excluded": 0},
            criterion={
                "name": "a changed set of solid nights triggers one stitch",
                "threshold": 1,
                "unit": "hook",
                "direction": "eq",
            },
            result={"trigger": "PASS", "skip": ["FAIL", "UNKNOWN", "NOT_APPLICABLE"]},
            evidence=["capture-host/qc_child.py", "capture-host/tests/test_qc_child_stitch.py"],
            reason=None,
            tool="capture-host/qc_child.py",
            commit=commit,
            at=at,
        ),
        indent=2,
    )


if __name__ == "__main__":
    import sys

    if "--verdict-sample" in sys.argv:
        print(_verdict_sample())
