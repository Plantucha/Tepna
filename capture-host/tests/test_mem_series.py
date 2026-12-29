# tepna-capture — tests/test_mem_series.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Row 2026-10-13-daemon-mem-block-not-drawn: the daemon's `mem:` journal lines become a per-PID series,
# and /api/mem serves it. Every line here is SYNTHETIC; the shape copies mem_log_line's output.

import asyncio
import datetime as dt
import os
import subprocess
from types import SimpleNamespace

import pytest
from aiohttp.test_utils import TestClient, TestServer

import capture
import heap_series
import mem_series
import telemetry
import webmon

FULL = (
    "2026-01-02T23:28:22-04:00 synthbox python[111]: 2026-01-02 23:28:22,347 INFO mem: VmRSS 161488 kB "
    "RssAnon 135864 kB VmSwap 0 kB · main arena 77320 kB hblkhd 2448 kB uordblks 52630 kB fordblks 24689 kB "
    "keepcost 2892 kB · all arenas heaps 8 system 77320 kB rest 24682 kB mmap 2448 kB · gc counts 340,0,0 "
    "collections 0,36,0 · VmHWM since last line 170000 kB"
)


def _line(pid, hhmmss, rss, zone="-04:00"):
    return (
        f"2026-01-02T{hhmmss}{zone} synthbox python[{pid}]: 2026-01-02 {hhmmss},000 INFO mem: VmRSS {rss} kB "
        f"RssAnon {rss - 1000} kB · main arena 9 kB · all arenas heaps 2 system 9 kB · gc counts 1,0,0 collections 0,1,0"
    )


def test_a_full_line_parses_every_field_with_its_floating_clock():
    r = mem_series.parse_mem_line(FULL)
    assert r["pid"] == 111 and r["offsetMin"] == -240
    assert r["tMs"] == int(dt.datetime(2026, 1, 2, 23, 28, 22, tzinfo=dt.timezone.utc).timestamp() * 1000)
    assert r["rss_kb"] == 161488 and r["rss_anon_kb"] == 135864 and r["swap_kb"] == 0
    assert r["main_arena_kb"] == 77320 and r["system_kb"] == 77320 and r["uordblks_kb"] == 52630
    assert r["hwm_kb"] == 170000 and r["heaps"] == 8 and r["gc_collections"] == [0, 36, 0]
    # The clean control for the two plants below: a line with no refusal and no pymalloc segment.
    assert r["hwm_reason"] is None
    assert (r["pymalloc_arenas"], r["pymalloc_held_kb"], r["pymalloc_live_kb"]) == (None, None, None)


def test_an_absent_or_null_figure_is_None_never_zero():
    """§∅: an older line carries no VmSwap and no VmHWM segment; a `null` figure stays null."""
    r = mem_series.parse_mem_line(_line(5, "01:00:00", 5000).replace("main arena 9", "main arena null"))
    assert r["swap_kb"] is None and r["hwm_kb"] is None and r["main_arena_kb"] is None
    bare = mem_series.parse_mem_line("2026-01-02T01:00:00Z synthbox python[5]: x INFO mem: VmRSS 7 kB")
    assert bare["rss_kb"] == 7 and bare["heaps"] is None and bare["gc_collections"] is None
    assert bare["offsetMin"] == 0


# ── THE WRITER'S OWN LINE ────────────────────────────────────────────────────────────────────────────
# The lines below come from `capture.mem_log_line` and the reasons from `capture.hwm_since_last_kb`, so a
# writer that changes its words reds here. The inputs are made up: a status file in tmp and a made-up snap.
HEAD = "2026-01-02T01:00:00Z synthbox python[5]: 2026-01-02 01:00:00,000 INFO "
PYMALLOC = {"arenas": 3, "held": 3 * 1048576, "live": 2048, "reason": None}


def _snap():
    return {
        "rss_kb": {"VmRSS": 1000, "RssAnon": 900, "RssFile": 100, "VmSwap": 0},
        "mallinfo2": dict.fromkeys(capture._MALLINFO2_FIELDS, 0) | {"reason": None},
        "arenas": {
            "heaps": 2,
            "fast": None,
            "rest": 0,
            "mmap": 0,
            "system_current": 0,
            "system_max": 0,
            "reason": None,
        },
        "gc": {"counts": [1, 0, 0], "collections": [0, 1, 0], "enabled": True},
    }


def _refusal(tmp_path, kind):
    """`(kB, reason)` from the writer itself: a reset the kernel refused, or one it did not honour."""
    status = tmp_path / "status"
    status.write_text("VmHWM:\t  900000 kB\nVmRSS:\t    1000 kB\n")
    clear = tmp_path / "clear_refs"
    clear.write_text("")
    # `refused`: the write itself fails. `not honoured`: the write lands and the peak does not move.
    clear_path = str(tmp_path / "no-such-dir" / "clear_refs") if kind == "refused" else str(clear)
    # The line of the failed reset is a correct window, and the line after it is not.
    first = HEAD + capture.mem_log_line(_snap(), *capture.hwm_since_last_kb(str(status), clear_path))
    row = mem_series.parse_mem_line(first)
    assert (row["hwm_kb"], row["hwm_reason"]) == (900000, None)
    return capture.hwm_since_last_kb(str(status), clear_path)


def test_the_line_after_a_refused_reset_gives_no_window_peak_either(tmp_path):
    """Its own reset works, but its figure was read before that reset, so it is the old peak."""
    _refusal(tmp_path, "refused")
    status, clear = tmp_path / "status", tmp_path / "clear_refs"
    status.write_text("VmHWM:\t 1000 kB\nVmRSS:\t 1000 kB\n")
    rows = [
        mem_series.parse_mem_line(
            HEAD + capture.mem_log_line(_snap(), *capture.hwm_since_last_kb(str(status), str(clear)))
        )
        for _line in range(2)
    ]
    assert rows[0]["hwm_kb"] is None
    assert rows[0]["hwm_reason"].startswith("VmHWM reset failed on the line before (refused, FileNotFoundError)")
    assert rows[1]["hwm_kb"] == 1000 and rows[1]["hwm_reason"] is None


@pytest.mark.parametrize("kind", ["refused", "not honoured"])
def test_PLANT_a_reset_the_kernel_did_not_do_gives_no_window_peak_and_the_writers_reason(tmp_path, kind):
    """The writer keeps the figure and says that it is an old peak. Under the key of a window that
    figure is a value nobody measured, so the key is None and the reason has its own key."""
    hwm, reason = _refusal(tmp_path, kind)
    assert hwm == 900000 and reason.startswith(f"VmHWM reset failed on the line before ({kind}, ")
    # The reason as the LAST segment, then with another reason after it: it ends at its own segment.
    for pymalloc in (None, PYMALLOC | {"reason": "pymalloc said no"}):
        line = HEAD + capture.mem_log_line(_snap(), hwm, reason, pymalloc)
        assert "VmHWM since last line 900000 kB" in line  # the figure stays in the journal line
        r = mem_series.parse_mem_line(line)
        assert r["hwm_kb"] is None and r["hwm_reason"] == reason
        assert r["rss_kb"] == 1000  # the refusal takes the window peak only


def test_a_reset_the_kernel_did_keeps_its_window_peak():
    """The control: the same line with no reason is a peak of its own window."""
    r = mem_series.parse_mem_line(HEAD + capture.mem_log_line(_snap(), 900000, None, PYMALLOC))
    assert r["hwm_kb"] == 900000 and r["hwm_reason"] is None


def test_PLANT_the_window_peak_has_its_own_shape_and_is_not_a_level():
    """A level can be drawn as a curve. A peak of a window cannot: the largest figure in a span is its peak."""
    shapes = mem_series.series([])["shapes"]
    assert shapes["hwm_kb"] == "peak-since-last-line"
    levels = [k for k, _ in mem_series.KB_FIELDS if k != "hwm_kb"] + [k for k, _ in mem_series.PYMALLOC_FIELDS]
    assert len(levels) == 14 and all(shapes[k] == "level" for k in levels)
    assert set(shapes) == set(levels) | {"hwm_kb", "heaps", "gc_collections"}


def test_PLANT_the_pymalloc_segment_gives_three_figures_and_an_unmeasured_one_is_None():
    r = mem_series.parse_mem_line(HEAD + capture.mem_log_line(_snap(), 5, None, PYMALLOC))
    # Three different numbers, so a figure under the wrong key cannot pass. Bytes become kB in the writer.
    assert (r["pymalloc_arenas"], r["pymalloc_held_kb"], r["pymalloc_live_kb"]) == (3, 3072, 2)
    unread = {"arenas": None, "held": None, "live": None, "reason": "no pymalloc here"}
    r = mem_series.parse_mem_line(HEAD + capture.mem_log_line(_snap(), 5, None, unread))
    assert (r["pymalloc_arenas"], r["pymalloc_held_kb"], r["pymalloc_live_kb"]) == (None, None, None)
    # A daemon that read no pymalloc figures writes no segment: absent, and never zero.
    r = mem_series.parse_mem_line(HEAD + capture.mem_log_line(_snap(), 5))
    assert (r["pymalloc_arenas"], r["pymalloc_held_kb"], r["pymalloc_live_kb"]) == (None, None, None)
    assert r["hwm_kb"] == 5


def test_a_zoneless_and_a_positive_zone_stamp():
    assert mem_series.parse_mem_line(_line(5, "01:00:00", 5000, zone=""))["offsetMin"] is None
    assert mem_series.parse_mem_line(_line(5, "01:00:00", 5000, zone="+0530"))["offsetMin"] == 330


def test_a_two_digit_zone_hour_reads_both_digits():
    """A single-digit zone hour cannot tell `zone[1:3]` from `zone[2:3]`: "05" and "5" are both 5."""
    assert mem_series.parse_mem_line(_line(5, "01:00:00", 5000, zone="+10:30"))["offsetMin"] == 630
    assert mem_series.parse_mem_line(_line(5, "01:00:00", 5000, zone="-1130"))["offsetMin"] == -690


def test_only_the_text_after_the_needle_is_the_body():
    """A figure just BEFORE `INFO mem:` belongs to the logger prefix, not to the mem line."""
    r = mem_series.parse_mem_line("2026-01-02T01:00:00Z synthbox python[5]: x rest 99 INFO mem: VmRSS 7 kB")
    assert r["rss_kb"] == 7 and r["rest_kb"] is None


def test_the_first_needle_opens_the_body():
    """A second `INFO mem: VmRSS` later in the line is text inside the body, not a new body."""
    r = mem_series.parse_mem_line(
        "2026-01-02T01:00:00Z synthbox python[5]: INFO mem: VmRSS 7 kB RssAnon 6 kB · echo INFO mem: VmRSS 9 kB"
    )
    assert r["rss_kb"] == 7 and r["rss_anon_kb"] == 6


def test_a_line_that_is_not_a_mem_line_is_skipped():
    assert mem_series.parse_mem_line("2026-01-02T01:00:00Z synthbox python[5]: INFO connected") is None
    assert mem_series.parse_mem_line("no stamp here INFO mem: VmRSS 7 kB") is None


def test_PLANT_a_restart_opens_a_new_segment_and_no_point_crosses_it():
    lines = [_line(10, "01:00:00", 900), _line(10, "01:01:00", 950), "noise", _line(20, "01:02:00", 100)]
    s = mem_series.series(lines)
    assert s["schema"] == "tepna.mem-series/1"
    assert [(g["pid"], len(g["points"])) for g in s["segments"]] == [(10, 2), (20, 1)]
    assert s["segments"][1]["points"][0]["rss_kb"] == 100
    assert s["shapes"]["gc_collections"] == "cumulative-per-pid" and s["shapes"]["rss_kb"] == "level"


def test_PLANT_the_repeated_hour_keeps_the_order_of_the_journal():
    """Two lines at +02:00, then two at +01:00 with the same civil hour. Sorted on `tMs` they mix."""
    lines = [
        _line(10, "02:10:00", 100, zone="+02:00"),
        _line(10, "02:50:00", 110, zone="+02:00"),
        _line(10, "02:20:00", 120, zone="+01:00"),
        _line(10, "02:55:00", 130, zone="+01:00"),
    ]
    out = mem_series.series(lines)
    pts = out["segments"][0]["points"]
    assert [p["rss_kb"] for p in pts] == [100, 110, 120, 130]
    assert [(p["axisMs"] - pts[0]["axisMs"]) // 60000 for p in pts] == [0, 40, 70, 105]
    assert out["axis"] == {"name": "instant", "key": "axisMs", "offsetMin": 120}


def test_a_pid_that_returns_after_another_is_a_third_segment():
    lines = [_line(10, "01:00:00", 1), _line(20, "01:01:00", 2), _line(10, "01:02:00", 3)]
    assert [g["pid"] for g in mem_series.series(lines)["segments"]] == [10, 20, 10]


NOW = dt.datetime(2026, 1, 2, 12, 0, 0)


def _run(rc, out="", err=""):
    calls = []

    def run(argv, **kw):
        calls.append(argv)
        return SimpleNamespace(returncode=rc, stdout=out, stderr=err)

    return run, calls


def test_read_passes_the_window_and_returns_the_series():
    run, calls = _run(0, _line(10, "11:00:00", 900) + "\n")
    out = mem_series.read_mem_series(2, now=NOW, run=run)
    assert out["segments"][0]["pid"] == 10
    assert out["window"] == {"hours": 2, "since": "2026-01-02T10:00:00", "until": "2026-01-02T12:00:00"}
    assert calls[0][calls[0].index("--since") + 1] == "2026-01-02 10:00:00"


def test_an_empty_window_is_an_empty_series_not_unreadable():
    run, _ = _run(1, "-- No entries --\n")
    assert mem_series.read_mem_series(1, now=NOW, run=run)["segments"] == []


def test_an_unreadable_journal_is_None_never_an_empty_series():
    assert mem_series.read_mem_series(1, now=NOW, run=_run(1, "", "Failed to open")[0]) is None
    assert mem_series.read_mem_series(1, now=NOW, run=_run(2, "")[0]) is None

    def boom(argv, **kw):
        raise OSError("no journalctl")

    assert mem_series.read_mem_series(1, now=NOW, run=boom) is None

    def slow(argv, **kw):
        raise subprocess.TimeoutExpired(argv, 60)

    assert mem_series.read_mem_series(1, now=NOW, run=slow) is None


def test_read_defaults_to_now_and_the_real_runner(monkeypatch):
    seen = {}

    def fake(argv, **kw):
        seen["kw"] = kw
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(subprocess, "run", fake)
    assert mem_series.read_mem_series(1)["segments"] == []
    assert seen["kw"]["timeout"] == 60
    # The parser reads `stdout` as str lines: bytes, or an uncaptured stream, would parse to nothing.
    assert seen["kw"]["capture_output"] is True and seen["kw"]["text"] is True


# ── /api/memory ──────────────────────────────────────────────────────────────────────────────────────
def _get(tmp_path, path):
    cfg = {"root": str(tmp_path), "clock": {"sudo": False}, "devices": []}
    app = webmon.make_app(
        telemetry.TelemetryBus(), cfg, str(tmp_path / "config.yaml"), "AA:AA:AA:AA:AA:AA", {"devices": {}}, None
    )

    async def go():
        c = TestClient(TestServer(app))
        await c.start_server()
        try:
            r = await c.get(path)
            return r.status, await r.json()
        finally:
            await c.close()

    return asyncio.run(go())


def test_api_mem_clamps_the_window_and_serves_the_series(tmp_path, monkeypatch):
    asked = []
    monkeypatch.setattr(webmon._mem, "read_mem_series", lambda h: asked.append(h) or {"segments": []})
    status, body = _get(tmp_path, "/api/memory")
    assert (status, body["segments"]) == (200, [])
    _get(tmp_path, "/api/memory?hours=500")
    _get(tmp_path, "/api/memory?hours=0")
    _get(tmp_path, "/api/memory?hours=abc")
    assert asked == [12.0, 72.0, 1.0, 12.0]


def test_api_mem_says_unreadable_with_503_and_null_segments(tmp_path, monkeypatch):
    monkeypatch.setattr(webmon._mem, "read_mem_series", lambda h: None)
    status, body = _get(tmp_path, "/api/memory")
    assert status == 503 and body["segments"] is None


# Row 2026-09-25-heap-growth-is-json-retention-not-a-buffer-leak. The journal's RssAnon and the probe's
# traced bytes reach the drawer in ONE response, each with its axis named, because a drawer holding two
# responses still owes the join — and the probe block says which absence it is when the probe never ran.
def test_api_mem_carries_the_heap_probe_block_and_names_its_axis(tmp_path, monkeypatch):
    monkeypatch.setattr(webmon._mem, "read_mem_series", lambda h: {"segments": []})
    status, body = _get(tmp_path, "/api/memory")
    assert status == 200
    probe = body["probe"]
    # Nothing armed the probe under this root, so the block is an ABSENCE with a reason — never [].
    assert probe["file"]["state"] == "absent" and probe["points"] is None
    assert probe["file"]["path"].endswith(os.path.join("captures", heap_series.PROBE_NAME))
    assert probe["shapes"]["traced_bytes"] == "level"
    assert probe["axis"]["name"] == "capture"
