# tepna-capture — ppg_grid_check.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# WHICH O2RING PPG FILES CARRY A FABRICATED TIMELINE?
#
# Nights captured between 2026-07-22 and 2026-07-25 were written by the frame-to-frame gap logic that
# rectified BLE arrival jitter into monotonic fabricated elapsed time (VIGIL-PPG-GRID-AUDIT §1). The fix
# is forward-only, so those files still claim more elapsed time than really passed — up to +1.8 % on the
# worst measured file, +210 s across 11.18 h of corpus.
#
# WHY THIS MARKS RATHER THAN REPAIRS. Re-deriving the correct grid needs the per-frame arrival times, and
# they are NOT recoverable from the file:
#   1. Frame boundaries are invisible. Each sample is stamped `arr - (nps-1-i)/fs`, so INSIDE a frame the
#      phone step is exactly 1/fs — and ACROSS a jitter-free boundary it is ALSO exactly 1/fs. A boundary
#      only becomes visible once jitter has moved it, i.e. precisely the information we would need in
#      order to undo that jitter.
#   2. The phone column is millisecond-quantized (`_phone_ts` truncates to ms) while the true step is
#      7.953 ms, so it lands on 8000/7000 us and the sub-ms structure is already gone.
# Any "repair" would therefore be an approximation — fabricating a grid to replace a fabricated grid,
# which is the exact failure class this work exists to remove. Marking is the honest option.
#
# The MEASUREMENT is still exact: it needs only the FIRST and LAST rows (device-clock span vs host-clock
# span), where millisecond quantization is negligible against a span of hundreds of seconds. `rows/wall`
# is reported alongside because it is what separates the two explanations — a grid that ran ahead while
# samples kept arriving at nominal rate is fabricated time, not lost data.
#
# Usage:  python3 ppg_grid_check.py <captures-root> [--threshold-pct 0.2] [--quiet]
# Exit 0 = every file within tolerance, or the folder holds no O2Ring PPG file at all; exit 1 = at
# least one file's timeline is materially wrong, too long or too short; exit 2 = files ARE present and
# NONE of them could be measured, or the root is not a folder, so the run examined nothing. The third code
# exists because the first two cannot say it:
# a corpus this tool could not read is not a corpus it found clean (§∅ — a failed look is no
# measurement). Reduced coverage ANNOTATES instead: a run that measured some files keeps its code and
# prints the unreadable count beside the measured one (owner ruling 2026-09-17).

from __future__ import annotations
import argparse
import datetime as _dt
import os
import re
import sys

# Above this the file's timeline is materially wrong and its beat intervals should not be trusted for
# HRV. The fixed algorithm lands at ~0.05 % on the same corpus, so 0.2 % sits clear of it while still
# catching every night the old code touched (worst measured: 1.79 %).
DEFAULT_THRESHOLD_PCT = 0.2

# Nominal O2Ring PPG ADC rate (capture.py O2PPG_FS_DEFAULT = 125.000, the crystal sample clock). Only used
# as the yardstick for "did the samples actually arrive?" — see _verdict. The FILE's row rate runs a touch
# higher (~125.7: 125.000 samples + the inserted `156` beat markers), so a healthy night clears this
# comfortably; the near-nominal test only fires when real samples were LOST. DEVICE-RATE-TRUTH §2.
NOMINAL_FS = 125.000

# Below this span the endpoint-only measurement is too noisy to judge: the phone column is quantized to
# 1 ms, and a session of a few seconds is dominated by its own start/stop edges. Report, never flag.
MIN_SPAN_S = 60.0

# At or above this fraction of nominal, the link delivered essentially every sample, so elapsed time the
# grid claims on TOP of that was invented rather than lost. Below it, samples really were missing and the
# advance is at least partly a legitimate record of loss — which this tool must not mislabel.
NEAR_NOMINAL_FRAC = 0.98

_O2_PPG_RE = re.compile(r"^Wellue_O2Ring-[\w-]+_\w+_\d{14}_PPG\.txt$")


def _verdict(m: dict, threshold_pct: float, nominal_fs: float = NOMINAL_FS) -> str:
    """'inflated' | 'rate-mismatch' | 'short-grid' | 'lossy' | 'ok' | 'unjudgeable'.

    The finding rests on separating the explanations for a grid that ran ahead of the host clock:

      * the link LOST time (legitimate — that is what the gap insertion is for) → `lossy`;
      * the code INVENTED time at each phantom gap, discretely → `inflated`;
      * the step itself is wrong, so the stretch is UNIFORM → `rate-mismatch`.

    `rows/wall` separates the first from the rest. The third was missing entirely, and its absence was
    not cosmetic: this tool reported a file with EXACTLY ZERO inserted gaps — one distinct `sensor_ns`
    delta across 331 551 steps — as `<-- TIMELINE INFLATED, +0.244 %, 6.4 s fabricated` under a banner
    asserting the timeline is "stretched at each phantom gap" and "cannot be repaired". Both clauses are
    false for a uniform stretch: there is no phantom gap, and a single scale factor recovers the span
    EXACTLY, because the endpoints are anchored to the phone clock (CAPTURE-HOST-DEEP-AUDIT §A3-rider).

    The file records the distinction for free and the tool was not reading it: a gap is a NON-MODAL
    `sensor_ns` delta, so a purely uniform stretch leaves the delta set a SINGLETON."""
    if m["wall_s"] < MIN_SPAN_S:
        return "unjudgeable"
    # The tolerance has two sides. A grid that claims LESS time than passed gives beat intervals that are
    # too short, and it read `ok` while the test had an upper bound only.
    if m["inflation"] * 100.0 < -threshold_pct:
        return "short-grid"
    if m["inflation"] * 100.0 <= threshold_pct:
        return "ok"
    if m["rows_per_wall"] < NEAR_NOMINAL_FRAC * nominal_fs:
        return "lossy"
    return "inflated" if m["gaps"] else "rate-mismatch"


def _first_and_last_row(path: str) -> tuple[str, str, int, dict, bool] | None:
    """(first_data_line, last_data_line, row_count, {ns_delta: count}, last_row_cut) — streamed, never
    loading the file whole (these run 30-80 MB). Returns None if the file has fewer than two data rows.

    A last line with no newline is a row that a stop cut. It is not counted and it is not the last row: a
    cut in the ns column still parses, as a much smaller number. The fifth value reports it.

    The delta HISTOGRAM is what tells a phantom gap from a mis-calibrated step, and it costs one extra
    field-split per row on a pass the row count already required. It stays small by construction: a
    uniform grid has ONE key, a gappy one a few dozen."""
    first = last = None
    n = 0
    deltas: dict[int, int] = {}
    prev_ns = None
    cut = False
    try:
        with open(path, "r", errors="replace") as fh:
            fh.readline()  # header
            for line in fh:
                if not line.endswith("\n"):
                    cut = True
                    break
                line = line.rstrip("\n")
                if not line:
                    continue
                if first is None:
                    first = line
                last = line
                n += 1
                try:
                    ns = int(line.split(";", 2)[1])
                except (ValueError, IndexError):
                    continue  # a torn row must not poison the histogram
                if prev_ns is not None:
                    deltas[ns - prev_ns] = deltas.get(ns - prev_ns, 0) + 1
                prev_ns = ns
    except OSError:
        return None
    if n < 2 or first is None or last is None:
        return None
    return first, last, n, deltas, cut


def grid_inflation(path: str) -> dict | None:
    """Measure one O2Ring PPG file's claimed elapsed time against the host clock.

    Returns {rows, wall_s, grid_s, inflation, fabricated_s, rows_per_wall, gaps, gap_seconds,
    distinct_steps, modal_step_ns, last_row_cut} or None when the file is unreadable / too short / malformed. Never
    raises, and never guesses: a file it cannot judge reports None rather than a reassuring zero."""
    got = _first_and_last_row(path)
    if got is None:
        return None
    first, last, rows, deltas, last_row_cut = got
    try:
        fp, lp = first.split(";"), last.split(";")
        if len(fp) < 3 or len(lp) < 3:
            return None
        t0 = _dt.datetime.fromisoformat(fp[0])
        t1 = _dt.datetime.fromisoformat(lp[0])
        ns0, ns1 = int(fp[1]), int(lp[1])
    except (ValueError, IndexError):
        return None
    wall = (t1 - t0).total_seconds()
    grid = (ns1 - ns0) / 1e9
    if wall <= 0:
        return None
    # THE MECHANISM, read off the file rather than assumed. The modal delta is the grid's step; every
    # delta that is not it is an inserted gap. A uniform stretch (a mis-calibrated step) leaves exactly
    # one distinct delta, so `gaps == 0` while `inflation` is non-zero is the signature of a rate error —
    # the case this tool used to report as unrepairable phantom-gap stretching.
    # `key=lambda d: deltas[d]`, not `key=deltas.get`: `dict.get` is typed as returning `V | None`,
    # so the comparison key is Optional and mypy cannot match it to max()'s overload. The subscript
    # cannot return None for a key taken from the same dict, which is also the stronger statement —
    # the `.get` form would have silently compared None if a key ever went missing.
    modal = max(deltas, key=lambda d: deltas[d]) if deltas else None
    gaps = sum(c for d, c in deltas.items() if d != modal)
    gap_seconds = sum(c * (d - modal) for d, c in deltas.items() if modal is not None and d > modal) / 1e9
    return {
        "rows": rows,
        "wall_s": wall,
        "grid_s": grid,
        "inflation": grid / wall - 1.0,
        "fabricated_s": grid - wall,
        # Samples delivered per second of REAL time. At nominal this says the link lost nothing, so any
        # inflation above is fabricated rather than a record of loss.
        "rows_per_wall": rows / wall,
        "gaps": gaps,
        "gap_seconds": gap_seconds,
        "distinct_steps": len(deltas),
        "modal_step_ns": modal,
        "last_row_cut": last_row_cut,
    }


def scan_ex(root: str) -> tuple[list[tuple[str, dict]], list[str]]:
    """`(measured, unreadable)` — the files this tool could judge, and the relative paths of the O2Ring
    PPG files that matched the filename pattern and that it could NOT.

    The second list is the answer `scan` cannot express. A file `grid_inflation` reports None for is
    dropped there, so a night holding thirteen unreadable PPG files and a night holding none at all
    both return an empty list. The caller needs those apart to tell a measurement of absence from a
    failed look, and `main` returns a different code for each. This is the split `list_dir_ex` draws
    beside `list_dir` in polar_psftp, for the same reason."""
    out = []
    unreadable = []
    for dirpath, _dirnames, filenames in os.walk(root):
        for fn in sorted(filenames):
            if not _O2_PPG_RE.match(fn):
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, root)
            m = grid_inflation(full)
            if m is None:
                unreadable.append(rel)
            else:
                out.append((rel, m))
    out.sort(key=lambda r: r[0])
    unreadable.sort()
    return out, unreadable


def scan(root: str) -> list[tuple[str, dict]]:
    """[(relative_path, measurement)] for every O2Ring PPG file under `root`, sorted by path. Walks the
    night folders; a file that cannot be judged is skipped rather than reported as clean. Callers that
    must REPORT that skip take `scan_ex` — this one cannot tell them it happened."""
    return scan_ex(root)[0]


def _print_unreadable(unreadable: list[str]) -> None:
    """The first ten paths, then a count. A box that wrote an unreadable file every night holds dozens,
    and dumping them all buries the verdict line they qualify."""
    for p in unreadable[:10]:
        print(f"    {p}")
    if len(unreadable) > 10:
        print(f"    … and {len(unreadable) - 10} more")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        description="Flag O2Ring PPG files whose timeline claims more elapsed "
        "time than really passed (VIGIL-PPG-GRID-AUDIT §1)."
    )
    ap.add_argument("root", help="captures root (the folder holding the YYYY-MM-DD night dirs)")
    ap.add_argument(
        "--threshold-pct",
        type=float,
        default=DEFAULT_THRESHOLD_PCT,
        help=f"flag above this inflation percentage (default {DEFAULT_THRESHOLD_PCT})",
    )
    ap.add_argument("--quiet", action="store_true", help="print only the flagged files")
    a = ap.parse_args(argv)

    if not os.path.isdir(a.root):
        # `os.walk` gives nothing for a path that is not a folder, and that read as a folder with no file.
        print(f"{a.root} is not a folder, so this run examined nothing")
        return 2
    results, unreadable = scan_ex(a.root)
    if not results:
        if unreadable:
            print(
                f"{len(unreadable)} O2Ring PPG file(s) matched under {a.root} and NONE of them could be "
                "measured, so this run says nothing about the corpus:"
            )
            _print_unreadable(unreadable)
            return 2
        print(f"no O2Ring PPG files found under {a.root}")
        return 0

    tallied = [(p, m, _verdict(m, a.threshold_pct)) for p, m in results]
    flagged = [(p, m) for p, m, v in tallied if v == "inflated"]
    rescalable = [(p, m) for p, m, v in tallied if v == "rate-mismatch"]
    short = [(p, m) for p, m, v in tallied if v == "short-grid"]
    print(f"{'file':46s} {'rows':>9s} {'wall_s':>8s} {'inflation':>10s} {'rows/wall':>10s} {'gaps':>6s}  verdict")
    print("-" * 116)
    for p, m, v in tallied:
        if a.quiet and v not in ("inflated", "rate-mismatch", "short-grid"):
            continue
        print(
            f"{p[-46:]:46s} {m['rows']:9d} {m['wall_s']:8.1f} "
            f"{m['inflation']:+9.3%} {m['rows_per_wall']:10.3f} {m['gaps']:6d}  "
            + {
                "inflated": "<-- PHANTOM GAPS (not repairable)",
                "rate-mismatch": "<-- UNIFORM RATE ERROR (exactly rescalable)",
                "short-grid": "<-- SHORT GRID (less time than passed)",
                "lossy": "lossy link (advance is real)",
                "ok": "ok",
                "unjudgeable": f"span <{MIN_SPAN_S:.0f}s — not judgeable",
            }[v]
        )
    print("-" * 116)
    counts = {
        k: sum(1 for _p, _m, v in tallied if v == k)
        for k in ("inflated", "rate-mismatch", "short-grid", "lossy", "ok", "unjudgeable")
    }
    total_fab = sum(m["fabricated_s"] for _p, m in flagged)
    print(
        f"{len(results)} file(s) measured — {counts['inflated']} PHANTOM-GAP, "
        f"{counts['rate-mismatch']} rate-mismatch, {counts['short-grid']} short-grid, {counts['lossy']} lossy, {counts['ok']} ok, "
        f"{counts['unjudgeable']} too short to judge"
        + (f", {len(unreadable)} UNREADABLE (never measured)" if unreadable else "")
    )
    if unreadable:
        print(
            f"\nUNREADABLE ({len(unreadable)} file(s)). The verdicts above cover the measured files "
            "only, and\nthese carry none. Every count on the line above is out of "
            f"{len(results)}, not {len(results) + len(unreadable)}."
        )
        _print_unreadable(unreadable)
    if flagged:
        print(
            f"\nPHANTOM-GAP ({len(flagged)} file(s), {total_fab:+.1f} s fabricated). Measured, not "
            "assumed: each of these\ncarries non-modal `sensor_ns` deltas, i.e. real inserted gaps. "
            "Their BEAT TIMELINES are stretched\nat each one. The sample RATE is unaffected (PpgDex "
            "takes the MEDIAN ns delta), so amplitude and\nmorphology work is fine — but do not trust "
            "them for HRV. They cannot be repaired: see this\nmodule's header for why the per-frame "
            "arrival times are unrecoverable from the file."
        )
    if rescalable:
        fab = sum(m["fabricated_s"] for _p, m in rescalable)
        print(
            f"\nUNIFORM RATE ERROR ({len(rescalable)} file(s), {fab:+.1f} s). These have ZERO inserted "
            "gaps — one distinct\n`sensor_ns` delta from first row to last — so nothing is stretched "
            "AT a gap and the wording above\ndoes not apply. The whole grid simply ran at the wrong "
            "step, which is the mis-calibrated\n`O2PPG_FS` of CAPTURE-HOST-DEEP-AUDIT §A3. This IS "
            "exactly repairable: the endpoints are anchored\nto the phone clock, so scaling the ns "
            "column by wall/grid recovers the span with no approximation."
        )
        for p, m in rescalable[:10]:
            print(f"    {p[-60:]:60s} scale x{m['wall_s'] / m['grid_s']:.6f}")
        if len(rescalable) > 10:
            print(f"    … and {len(rescalable) - 10} more")
    cut = [p for p, m in results if m["last_row_cut"]]
    if cut:
        print(f"\n{len(cut)} file(s) end in a cut row. That row is not counted, and the row before it is the last one:")
        _print_unreadable(cut)
    if short:
        lost = sum(m["fabricated_s"] for _p, m in short)
        print(
            f"\nSHORT GRID ({len(short)} file(s), {lost:+.1f} s). Each of these claims less time than the "
            "phone clock\nmeasured, so a beat interval read from it is too short. Two causes give this "
            "result: a step that is\ntoo small, or lost samples with no gap inserted. This tool does not "
            "tell them apart, so do not\nrescale these files on its word."
        )
    return 1 if flagged or rescalable or short else 0


if __name__ == "__main__":  # pragma: no cover — CLI entry
    sys.exit(main())
