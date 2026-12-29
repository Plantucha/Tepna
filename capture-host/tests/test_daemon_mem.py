# tepna-capture — tests/test_daemon_mem.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Daemon-RSS part A: the status tick publishes RSS beside glibc's allocator accounting and the gc
counters, and the journal keeps the series.

The climb under investigation was measured from OUTSIDE the process (94 → 549 MB over one night, smooth
at ~+300 MB/6 h while streams record). From outside, memory Python freed and glibc kept is
indistinguishable from live objects, and `smaps` is root-only on the box. These are the three
populations that separate them, published from inside."""

import asyncio
import ctypes

import pytest

import capture
from tests.test_capture_coverage_100 import _run, _stop_after


def _unresolved(monkeypatch):
    """Put the process-wide resolution back to its pre-first-call state."""
    monkeypatch.setattr(capture, "_MALLINFO2", None)
    monkeypatch.setattr(capture, "_MALLINFO2_REASON", None)
    monkeypatch.setattr(capture, "_MALLINFO2_TRIED", False)
    monkeypatch.setattr(capture, "_MALLOC_INFO", None)
    monkeypatch.setattr(capture, "_MALLOC_INFO_REASON", None)
    monkeypatch.setattr(capture, "_MALLOC_INFO_TRIED", False)


# ── mallinfo2 ────────────────────────────────────────────────────────────────────────────────────


def test_the_ten_fields_come_back_in_bytes_and_in_declaration_order(monkeypatch):
    """ctypes maps a struct BY POSITION, so the field tuple is the labelling. A fake libc returning a
    struct whose members are 0,1,2… proves each name sits where glibc puts it."""
    _unresolved(monkeypatch)
    probe = capture._Mallinfo2(*range(len(capture._MALLINFO2_FIELDS)))

    class _FakeCtypes:
        Structure = ctypes.Structure
        c_size_t = ctypes.c_size_t

        class PyDLL:
            def __init__(self, _name):
                pass

            def __getattr__(self, name):
                assert name == "mallinfo2"

                class _Fn:
                    restype = None
                    argtypes = None

                    def __call__(self):
                        return probe

                return _Fn()

    monkeypatch.setattr(capture, "ctypes", _FakeCtypes)
    out = capture.mallinfo2()
    assert out["reason"] is None
    assert [out[k] for k in capture._MALLINFO2_FIELDS] == list(range(10))
    assert capture._MALLINFO2_FIELDS[0] == "arena" and capture._MALLINFO2_FIELDS[8] == "fordblks"


def test_the_binding_goes_through_PyDLL_not_CDLL(monkeypatch):
    """The measured reason this matters (see `_resolve_mallinfo2`): a CDLL call releases the GIL and pays
    12–25 ms re-acquiring it under 8 churning threads, on a loop whose own latency is the open question.
    A fake whose CDLL raises makes the regression fail here rather than on the box."""
    _unresolved(monkeypatch)
    used = []

    class _FakeCtypes:
        Structure = ctypes.Structure
        c_size_t = ctypes.c_size_t

        @staticmethod
        def CDLL(_name):  # noqa: N802 — mirrors the ctypes name
            raise AssertionError("CDLL releases the GIL — the instrument must not")

        class PyDLL:
            def __init__(self, _name):
                used.append("PyDLL")

            def __getattr__(self, _name):
                class _Fn:
                    restype = None
                    argtypes = None

                    def __call__(self):
                        return capture._Mallinfo2()

                return _Fn()

    monkeypatch.setattr(capture, "ctypes", _FakeCtypes)
    capture.mallinfo2()
    assert used == ["PyDLL"]


def test_a_libc_without_the_symbol_reads_null_with_a_reason(monkeypatch):
    """§∅. musl, or glibc before 2.33. `mallinfo` is not a fallback: its fields are `int` and wrap at
    2 GB, which is inside this daemon's range."""
    _unresolved(monkeypatch)

    class _FakeCtypes:
        Structure = ctypes.Structure
        c_size_t = ctypes.c_size_t

        class PyDLL:
            def __init__(self, _name):
                pass

            def __getattr__(self, name):
                raise AttributeError(name)

    monkeypatch.setattr(capture, "ctypes", _FakeCtypes)
    out = capture.mallinfo2()
    assert out["reason"] == "mallinfo2 unavailable: AttributeError"
    assert all(out[k] is None for k in capture._MALLINFO2_FIELDS)


def test_a_platform_that_cannot_dlopen_itself_reads_null_with_a_reason(monkeypatch):
    _unresolved(monkeypatch)

    class _FakeCtypes:
        Structure = ctypes.Structure
        c_size_t = ctypes.c_size_t

        class PyDLL:
            def __init__(self, _name):
                raise OSError("cannot open self")

    monkeypatch.setattr(capture, "ctypes", _FakeCtypes)
    out = capture.mallinfo2()
    assert out["reason"] == "mallinfo2 unavailable: OSError"
    assert out["arena"] is None


def test_a_call_that_raises_reports_the_failure_and_keeps_the_loop_alive(monkeypatch):
    """An instrument never takes the status loop down, and a failed read is absence, not zero."""
    _unresolved(monkeypatch)

    def _boom():
        raise RuntimeError("struct mismatch")

    monkeypatch.setattr(capture, "_MALLINFO2", _boom)
    monkeypatch.setattr(capture, "_MALLINFO2_TRIED", True)
    out = capture.mallinfo2()
    assert out["reason"] == "mallinfo2 call failed: RuntimeError"
    assert all(out[k] is None for k in capture._MALLINFO2_FIELDS)


def test_the_resolution_happens_once_per_process(monkeypatch):
    """`_MALLINFO2_TRIED` is the latch: a box without the symbol must not pay a dlopen every 10 s."""
    _unresolved(monkeypatch)
    n = {"calls": 0}
    real = capture._resolve_mallinfo2

    def counted():
        n["calls"] += 1
        real()

    monkeypatch.setattr(capture, "_resolve_mallinfo2", counted)
    capture.mallinfo2()
    capture.mallinfo2()
    capture.mallinfo2()
    assert n["calls"] == 1


def test_the_real_libc_answers_or_names_its_absence():
    """The one test that runs against whatever libc the gate runs on. Either shape is correct; a third
    shape — fields present AND a reason, or every field 0 — is not."""
    out = capture.mallinfo2()
    if out["reason"] is None:
        assert out["arena"] is not None and out["uordblks"] > 0
        assert out["uordblks"] <= out["arena"] + out["hblkhd"], out
    else:
        assert "mallinfo2" in out["reason"]
        assert all(out[k] is None for k in capture._MALLINFO2_FIELDS)


# ── gc counters ──────────────────────────────────────────────────────────────────────────────────


def test_the_gc_counters_are_the_cheap_half(monkeypatch):
    """Not `gc_snapshot()`, whose durations exist only inside an armed probe window, and not
    `len(gc.get_objects())`, which materialises every tracked object on a 10 s loop."""
    monkeypatch.setattr(capture.gc, "get_count", lambda: (7, 3, 1))
    monkeypatch.setattr(
        capture.gc,
        "get_stats",
        lambda: [{"collections": 100}, {"collections": 9}, {"collections": 2}],
    )
    out = capture.gc_counters()
    assert out["counts"] == [7, 3, 1] and out["collections"] == [100, 9, 2] and out["enabled"] in (True, False)


def test_a_generation_cpython_does_not_report_is_null_not_zero(monkeypatch):
    """§∅. Zero collections and no answer are different facts."""
    monkeypatch.setattr(capture.gc, "get_stats", lambda: [{"collections": 4}])
    out = capture.gc_counters()
    assert out["collections"] == [4, None, None]


# ── every arena, not only the main one ───────────────────────────────────────────────────────────

#: Two heaps whose own `<total type="rest">` differs from the root's, so a parser reading the nested one
#: produces 111 and the correct one produces 777. The root also carries an `<aspace>` element this does
#: not read, and a `<total>` with no `size` attribute at all.
_TWO_HEAPS = b"""<malloc version="1">
<heap nr="0"><sizes/><total type="rest" count="1" size="111"/><system type="current" size="222"/></heap>
<heap nr="1"><sizes/><total type="rest" count="1" size="333"/><system type="current" size="444"/></heap>
<total type="fast" count="2" size="88"/>
<total type="rest" count="9" size="777"/>
<total type="mmap" count="2"/>
<system type="current" size="5000"/>
<system type="max" size="6000"/>
<aspace type="total" size="5000"/>
</malloc>"""


def test_the_totals_are_the_root_elements_not_a_heaps_own(monkeypatch):
    """🔴 THE defect this function exists to prevent. `<total type="rest">` appears inside EVERY heap and
    once at the root, with identical spelling. The root one is the across-arena sum; a nested one
    describes a single arena. Reading the first match gives one arena's figure labelled as the total."""
    out = capture.parse_malloc_info(_TWO_HEAPS)
    assert out["rest"] == 777 and out["heaps"] == 2
    assert out["fast"] == 88 and out["system_current"] == 5000 and out["system_max"] == 6000


def test_an_element_glibc_did_not_write_is_null_not_zero():
    """§∅, measured: glibc 2.43 writes NO root-level `<total type="fast">` at all on a single-arena
    process, and `<total type="mmap">` here carries no `size`. Both read `null`."""
    out = capture.parse_malloc_info(_TWO_HEAPS)
    assert out["mmap"] is None
    assert capture.parse_malloc_info(b'<malloc version="1"></malloc>') == {
        "heaps": 0,
        "fast": None,
        "rest": None,
        "mmap": None,
        "system_current": None,
        "system_max": None,
    }


def test_a_size_that_is_not_a_number_is_null_not_a_guess():
    """A non-numeric attribute is an absence, never `int()` on a hope."""
    out = capture.parse_malloc_info(b'<malloc><total type="rest" size="-1"/></malloc>')
    assert out["rest"] is None


def _glibc_like(heaps: int, bins: int) -> bytes:
    """A document shaped the way glibc writes one: every arena carries the `<sizes>` section this probe
    reads none of, and the across-arena summary sits after the last `</heap>`."""
    body = []
    for n in range(heaps):
        sizes = "".join(
            f'<size from="{16 + i * 16}" to="{31 + i * 16}" total="{(i + 1) * 64}" count="{i + 1}"/>'
            for i in range(bins)
        )
        body.append(
            f'<heap nr="{n}">\n<sizes>{sizes}<unsorted from="0" to="0" total="7" count="1"/></sizes>\n'
            f'<total type="fast" count="1" size="{n + 1}"/><total type="rest" count="2" size="{100 + n}"/>'
            f'<system type="current" size="{1000 + n}"/><system type="max" size="{1000 + n}"/>'
            f'<aspace type="total" size="{1000 + n}"/></heap>'
        )
    root = (
        '<total type="fast" count="3" size="99"/><total type="rest" count="4" size="888"/>'
        '<total type="mmap" count="1" size="4096"/>'
        '<system type="current" size="70000"/><system type="max" size="80000"/>'
        '<aspace type="total" size="70000"/>'
    )
    return ('<malloc version="1">\n' + "\n".join(body) + "\n" + root + "\n</malloc>").encode()


def test_THE_WHOLE_DOCUMENT_IS_NOT_PARSED_WHEN_THE_SUMMARY_TAIL_ANSWERS(monkeypatch):
    """🔴 The six numbers live after the last `</heap>`, and every byte before it is bins this probe
    never reads. Building the tree anyway cost 0.221 ms and a 214 kB allocation peak per status tick on
    the rig, against 0.008 ms and 14 kB for the slice. The spy asserts the CALL, not the duration: a
    reader that still parses the whole document is the defect, however fast the box is."""
    doc = _glibc_like(9, 120)
    real = capture._arena_totals
    seen: list[int] = []

    def spy(d: bytes) -> dict:
        seen.append(len(d))
        return real(d)

    monkeypatch.setattr(capture, "_arena_totals", spy)
    out = capture.parse_malloc_info(doc)
    assert out == real(doc)
    assert out["heaps"] == 9 and out["rest"] == 888 and out["system_current"] == 70000
    assert len(seen) == 1 and seen[0] * 10 < len(doc)


def test_A_DOCUMENT_WHOSE_SUMMARY_COMES_BEFORE_THE_HEAPS_IS_READ_WHOLE(monkeypatch):
    """The slice answers only when it found a root `<system type="current">`. glibc writes the summary
    last today; an order this reader cannot see is not an order it may guess at."""
    doc = (
        b'<malloc version="1">\n<total type="rest" count="9" size="777"/>\n'
        b'<system type="current" size="5000"/>\n'
        b'<heap nr="0"><sizes/><total type="rest" size="111"/><system type="current" size="222"/></heap>\n'
        b"</malloc>"
    )
    out = capture.parse_malloc_info(doc)
    assert out["rest"] == 777 and out["system_current"] == 5000 and out["heaps"] == 1


def test_A_TAIL_THAT_IS_NOT_A_DOCUMENT_OF_ITS_OWN_IS_READ_WHOLE(monkeypatch):
    """A `</heap>` inside a CDATA section moves the cut, so the slice opens on a `]]>` that no document
    may carry. The whole document still parses, and it decides — a slice that throws reports nothing."""
    doc = (
        b'<malloc version="1">\n<heap nr="0"><sizes/><total type="rest" size="111"/></heap>\n'
        b"<![CDATA[ </heap> ]]>\n"
        b'<total type="rest" count="9" size="777"/>\n<system type="current" size="5000"/>\n</malloc>'
    )
    out = capture.parse_malloc_info(doc)
    assert out["rest"] == 777 and out["system_current"] == 5000 and out["heaps"] == 1


def test_a_document_that_does_not_parse_reads_null_with_a_reason(monkeypatch):
    monkeypatch.setattr(capture, "malloc_info_xml", lambda: (b"<malloc>truncated", None))
    out = capture.malloc_arenas()
    assert all(out[k] is None for k in capture._ARENA_KEYS)
    assert out["reason"].startswith("malloc_info XML unparsable: ")


class _FakeStream:
    """A libc whose four symbols are scripted: `nul` makes `open_memstream` fail, `empty` leaves the
    buffer NULL, and `raises` makes the call itself throw. Every path records its `free` calls."""

    def __init__(self, mode="ok", xml=b"<malloc/>"):
        self.mode, self.xml, self.freed = mode, xml, []

    def _symbol(self, name):
        outer = self

        class _Fn:
            restype = None
            argtypes = None

            def __call__(self, *a):
                if name == "open_memstream":
                    if outer.mode == "nul":
                        return None
                    if outer.mode == "raises":
                        raise RuntimeError("scripted")
                    if outer.mode != "empty":
                        a[0]._obj.value = outer.xml
                        a[1]._obj.value = len(outer.xml)
                    return 7
                if name == "free":
                    outer.freed.append(a[0])
                return 0

        return _Fn()

    def __getattr__(self, name):
        return self._symbol(name)


def _fake_libc(monkeypatch, stream):
    class _FakeCtypes:
        c_void_p, c_int, c_char_p, c_size_t = (ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_size_t)
        byref, cast, string_at, POINTER = (ctypes.byref, ctypes.cast, ctypes.string_at, ctypes.POINTER)
        Structure = ctypes.Structure

        @staticmethod
        def CDLL(_name):  # noqa: N802 — mirrors the ctypes name
            raise AssertionError("CDLL releases the GIL — the instrument must not")

        @staticmethod
        def PyDLL(_name):  # noqa: N802 — mirrors the ctypes name
            return stream

    monkeypatch.setattr(capture, "ctypes", _FakeCtypes)


def test_the_arena_binding_also_goes_through_PyDLL(monkeypatch):
    """Same measurement as `mallinfo2`: a CDLL call releases the GIL and pays milliseconds re-acquiring
    it. `malloc_info` takes the SAME arena locks, so it gets the same binding."""
    _unresolved(monkeypatch)
    stream = _FakeStream(xml=_TWO_HEAPS)
    _fake_libc(monkeypatch, stream)
    out = capture.malloc_arenas()
    assert out["rest"] == 777 and out["reason"] is None


def test_the_buffer_is_freed_on_every_path_that_allocated_one(monkeypatch):
    """An instrument that leaked 4 kB a minute would become the thing it measures. `open_memstream`
    allocates with `malloc`, and nothing but `free` releases it."""
    _unresolved(monkeypatch)
    stream = _FakeStream(xml=_TWO_HEAPS)
    _fake_libc(monkeypatch, stream)
    capture.malloc_arenas()
    capture.malloc_arenas()
    assert len(stream.freed) == 2


def test_open_memstream_returning_NULL_is_a_reason_not_a_crash(monkeypatch):
    _unresolved(monkeypatch)
    _fake_libc(monkeypatch, _FakeStream(mode="nul"))
    out = capture.malloc_arenas()
    assert out["reason"] == "malloc_info: open_memstream returned NULL"
    assert all(out[k] is None for k in capture._ARENA_KEYS)


def test_a_stream_with_no_document_names_itself_rather_than_the_parser(monkeypatch):
    """The buffer stayed NULL with no error reported. There is nothing to parse, so the reason says so
    instead of handing `None` to the parser."""
    _unresolved(monkeypatch)
    _fake_libc(monkeypatch, _FakeStream(mode="empty"))
    out = capture.malloc_arenas()
    assert out["reason"] == "malloc_info: no document"


def test_a_call_that_raises_keeps_the_status_loop_alive(monkeypatch):
    _unresolved(monkeypatch)
    stream = _FakeStream(mode="raises")
    _fake_libc(monkeypatch, stream)
    out = capture.malloc_arenas()
    assert out["reason"] == "malloc_info call failed: RuntimeError"
    assert stream.freed == []  # nothing was allocated, so nothing is freed


def test_a_libc_without_malloc_info_reads_null_with_a_reason(monkeypatch):
    """§∅. The reason names the symbol, so a reader never has to guess which instrument went absent."""
    _unresolved(monkeypatch)

    class _NoSymbol:
        def __getattr__(self, name):
            raise AttributeError(name)

    _fake_libc(monkeypatch, _NoSymbol())
    assert capture.malloc_arenas()["reason"] == "malloc_info unavailable: AttributeError"


def test_a_platform_that_cannot_dlopen_itself_has_no_arena_view_either(monkeypatch):
    """The `mallinfo2` sibling of this test covers the same OSError on the other resolver — both are
    needed, because each caches its own reason and a reader must be told which view is absent."""
    _unresolved(monkeypatch)

    class _FakeCtypes:
        @staticmethod
        def PyDLL(_name):  # noqa: N802 — mirrors the ctypes name
            raise OSError("no self-dlopen")

    monkeypatch.setattr(capture, "ctypes", _FakeCtypes)
    assert capture.malloc_arenas()["reason"] == "malloc_info unavailable: OSError"


def test_the_arena_resolution_happens_once_per_process(monkeypatch):
    """One `PyDLL(None)` per process, not one per 10 s tick."""
    _unresolved(monkeypatch)
    n = {"calls": 0}
    real = capture._resolve_malloc_info

    def counted():
        n["calls"] += 1
        real()

    monkeypatch.setattr(capture, "_resolve_malloc_info", counted)
    capture.malloc_arenas()
    capture.malloc_arenas()
    capture.malloc_arenas()
    assert n["calls"] == 1


def test_the_real_libc_reports_more_than_the_main_arena_or_names_its_absence():
    """The whole reason this sits beside `mallinfo2`: on the real libc the across-arena `system_current`
    must be a real figure. Written as either/or so a musl box reports an absence instead of failing."""
    out = capture.malloc_arenas()
    if out["reason"] is None:
        assert out["heaps"] >= 1 and out["system_current"] > 0
        assert out["rest"] is not None
    else:
        assert out["reason"].startswith("malloc_info")


# ── the line ─────────────────────────────────────────────────────────────────────────────────────


def _snap(**kw):
    base = {
        "rss_kb": {"VmRSS": 262144, "RssAnon": 245760, "RssFile": 16384, "VmSwap": 94208},
        "mallinfo2": dict.fromkeys(capture._MALLINFO2_FIELDS, 0)
        | {
            "arena": 300 * 1024,
            "hblkhd": 64 * 1024 * 1024,
            "uordblks": 200 * 1024,
            "fordblks": 100 * 1024,
            "keepcost": 95 * 1024,
            "reason": None,
        },
        "arenas": {
            # measured shape: 9 heaps, `fast` absent on glibc 2.43, totals across every arena
            "heaps": 9,
            "fast": None,
            "rest": 3099171,
            "mmap": 401408,
            "system_current": 6656000,
            "system_max": 6688768,
            "reason": None,
        },
        "gc": {"counts": [700, 3, 1], "collections": [12345, 1100, 9], "enabled": True},
    }
    base.update(kw)
    return base


def test_the_line_is_one_unit_throughout():
    """kB for every figure, including the `mallinfo2` ones that arrive in BYTES — a line mixing the two
    is a 1024x reading error waiting to be made."""
    line = capture.mem_log_line(_snap())
    assert line == (
        "mem: VmRSS 262144 kB RssAnon 245760 kB VmSwap 94208 kB · main arena 300 kB hblkhd 65536 kB uordblks 200 kB "
        "fordblks 100 kB keepcost 95 kB · all arenas heaps 9 system 6500 kB rest 3026 kB mmap 392 kB "
        "· gc counts 700,3,1 collections 12345,1100,9"
    )


def test_an_unmeasured_figure_prints_null_and_the_reason_rides_the_line():
    """§∅ on the journal surface too: a 0 here would read as "the allocator holds nothing"."""
    snap = _snap(
        rss_kb={"VmRSS": None, "RssAnon": None, "RssFile": None, "VmSwap": None},
        mallinfo2=dict.fromkeys(capture._MALLINFO2_FIELDS) | {"reason": "mallinfo2 unavailable: AttributeError"},
        arenas=dict.fromkeys(capture._ARENA_KEYS) | {"reason": "malloc_info unavailable: AttributeError"},
        gc={"counts": [1, 2, 3], "collections": [5, None, None], "enabled": True},
    )
    line = capture.mem_log_line(snap)
    assert "VmRSS null kB" in line and "VmSwap null kB" in line and "main arena null kB" in line
    assert "all arenas heaps null system null kB" in line
    assert "collections 5,null,null" in line
    # each instrument names its own absence, and one absent instrument never speaks for the other
    assert line.endswith("· mallinfo2 unavailable: AttributeError · malloc_info unavailable: AttributeError")
    assert " 0 kB" not in line


# ── the status tick ──────────────────────────────────────────────────────────────────────────────


def _loop(monkeypatch, tmp_path, passes=1, **kw):
    monkeypatch.setitem(capture.STATUS, "devices", {})
    monkeypatch.setattr(capture.writers, "live_loss_check", lambda prev: ([], {}))
    monkeypatch.setattr(capture.writers, "open_writer_paths", lambda: [])
    capture._STOP = asyncio.Event()
    _stop_after(monkeypatch, passes)
    _run(capture.status_loop(str(tmp_path), **kw))
    capture._STOP.clear()


def test_the_status_tick_publishes_the_four_populations(tmp_path, monkeypatch, caplog):
    with caplog.at_level("INFO"):
        _loop(monkeypatch, tmp_path)
    mem = capture.STATUS["mem"]
    assert set(mem) == {"rss_kb", "mallinfo2", "arenas", "gc"}
    assert set(mem["rss_kb"]) == {"VmRSS", "RssAnon", "RssFile", "VmSwap"}
    assert set(mem["mallinfo2"]) == {*capture._MALLINFO2_FIELDS, "reason"}
    assert set(mem["arenas"]) == {*capture._ARENA_KEYS, "reason"}
    assert mem["gc"]["counts"] and len(mem["gc"]["collections"]) == 3
    assert any(r.getMessage().startswith("mem: VmRSS ") for r in caplog.records)


def test_the_journal_cadence_is_not_the_publish_cadence(tmp_path, monkeypatch, caplog):
    """The block is published every 10 s tick; the line is not. 8640 lines a day for a smooth 6 h curve
    is volume without information, and the owner's standing ruling on journal flood is to measure it."""
    with caplog.at_level("INFO"):
        _loop(monkeypatch, tmp_path, passes=4, mem_log_sec=3600)
    assert sum(r.getMessage().startswith("mem: ") for r in caplog.records) == 1


def test_zero_publishes_the_block_and_logs_nothing(tmp_path, monkeypatch, caplog):
    """Same convention as `stream.stall_sec`: 0 disables, and it disables the LINE only — a box that
    wants no journal volume still keeps the status block for the monitor."""
    with caplog.at_level("INFO"):
        _loop(monkeypatch, tmp_path, passes=3, mem_log_sec=0)
    assert not any(r.getMessage().startswith("mem: ") for r in caplog.records)
    assert capture.STATUS["mem"]["gc"]["counts"]


# ── the windowed peak (residue 2026-10-18-vmhwm-is-per-process-so-a-nights-peak-is-unobservable-…) ──
# VmHWM is the peak since the PROCESS started, and the daemon restarts at every deploy. The line carries
# the peak since the previous line instead, so a night's peak is the largest figure inside the night.


def _status_file(tmp_path, body):
    p = tmp_path / "status"
    p.write_text(body)
    return str(p)


def test_the_window_reads_VmHWM_and_then_resets_it(tmp_path):
    status = _status_file(tmp_path, "Name:\tpython\nVmHWM:\t    4096 kB\nVmRSS:\t    2048 kB\n")
    clear = tmp_path / "clear_refs"
    clear.write_text("")
    assert capture.hwm_since_last_kb(status, str(clear)) == (4096, None)
    assert clear.read_text() == "5", "5 resets the peak only; 1 to 4 clear page bits instead"


def test_a_kernel_that_refuses_each_reset_gives_a_reason_on_each_line_after_the_first(tmp_path):
    """The read comes before the reset, so the first line holds the correct peak of its own window."""
    status = _status_file(tmp_path, "VmHWM:\t    4096 kB\n")
    got = [capture.hwm_since_last_kb(status, str(tmp_path)) for _ in range(3)]  # a directory takes no write
    old = "VmHWM reset failed on the line before (refused, IsADirectoryError): the figure is not the peak of this line alone"
    assert got == [(4096, None), (4096, old), (4096, old)]


@pytest.mark.parametrize(
    "kind",
    ["refused, IsADirectoryError", "not honoured, 900000 kB still over VmRSS 100000 kB after the write"],
)
def test_the_line_after_a_failed_reset_still_holds_the_old_peak_and_says_so(tmp_path, kind):
    """A made-up kernel fails one reset and does the next ones. The read comes before the reset, so the second
    figure is still the old peak. Only the third one is the peak of its own line."""
    clear = tmp_path / "clear_refs"
    clear.write_text("")
    high, low = "VmHWM:\t 900000 kB\nVmRSS:\t 100000 kB\n", "VmHWM:\t 100000 kB\nVmRSS:\t 100000 kB\n"
    status = _status_file(tmp_path, high)
    hwm, why = capture.hwm_since_last_kb(status, str(tmp_path if kind.startswith("refused") else clear))
    assert (hwm, why) == (900000, None), "the failed reset comes after the read of this line"

    # This reset works. A read of the status file gives the old peak until the write, and the new one after it.
    reads = iter([high, low])
    real = capture.proc_rss_kb

    def _read(path, keys):
        _status_file(tmp_path, next(reads))
        return real(path, keys=keys)

    with pytest.MonkeyPatch.context() as m:
        m.setattr(capture, "proc_rss_kb", _read)
        second = capture.hwm_since_last_kb(status, str(clear))
    assert second == (
        900000,
        f"VmHWM reset failed on the line before ({kind}): the figure is not the peak of this line alone",
    )
    assert capture.hwm_since_last_kb(status, str(clear)) == (100000, None)


def test_a_failed_reset_of_one_process_says_nothing_about_another(tmp_path):
    clear = tmp_path / "clear_refs"
    clear.write_text("")
    (tmp_path / "other").mkdir()
    body = "VmHWM:\t 4096 kB\nVmRSS:\t 4096 kB\n"
    status = _status_file(tmp_path, body)
    capture.hwm_since_last_kb(status, str(tmp_path))
    assert capture.hwm_since_last_kb(_status_file(tmp_path / "other", body), str(clear)) == (4096, None)
    assert capture.hwm_since_last_kb(status, str(clear))[1] is not None


def test_an_unreadable_peak_is_None_not_zero(tmp_path):
    clear = tmp_path / "clear_refs"
    assert capture.hwm_since_last_kb(str(tmp_path / "absent"), str(clear)) == (None, None)
    assert capture.hwm_since_last_kb(_status_file(tmp_path, "VmRSS:\t 1 kB\n"), str(clear)) == (None, None)


def test_proc_rss_kb_keeps_its_default_keys_when_no_keys_are_named(tmp_path):
    status = _status_file(tmp_path, "VmHWM:\t 9 kB\nVmRSS:\t 7 kB\nRssAnon:\t 5 kB\nRssFile:\t 2 kB\n")
    assert capture.proc_rss_kb(status) == {"VmRSS": 7, "RssAnon": 5, "RssFile": 2, "VmSwap": None}
    assert capture.proc_rss_kb(status, keys=("VmHWM",)) == {"VmHWM": 9}


def test_an_accepted_write_the_kernel_ignored_is_a_named_refusal(tmp_path):
    # 🔴 THE GATE'S OWN RUNNER DID THIS: 371004 kB twice across a 64 MiB spike that had already been
    # freed (GitHub run 40224410380, 2026-10-25). The write landed and the peak never moved, so every
    # later figure was the peak since process start while the line called it the peak of its minute.
    clear = tmp_path / "clear_refs"
    clear.write_text("")
    status = _status_file(tmp_path, "VmHWM:\t  402449 kB\nVmRSS:\t  400400 kB\n")
    assert capture.hwm_since_last_kb(status, str(clear)) == (402449, None)
    hwm, why = capture.hwm_since_last_kb(status, str(clear))
    assert hwm == 402449, "the figure still ships; what changes is what it MEANS"
    assert why == (
        "VmHWM reset failed on the line before (not honoured, 402449 kB still over VmRSS 400400 kB after the "
        "write): the figure is not the peak of this line alone"
    )
    assert clear.read_text() == "5", "the write is not the thing that failed"


def test_a_peak_exactly_one_slack_above_the_resident_set_is_honoured(tmp_path):
    # The slack covers the process growing between the write and the re-read, so the boundary itself
    # reads as honoured and one kB past it does not.
    clear = tmp_path / "clear_refs"
    clear.write_text("")
    status = _status_file(tmp_path, "VmHWM:\t  402448 kB\nVmRSS:\t  400400 kB\n")
    assert capture.hwm_since_last_kb(status, str(clear)) == (402448, None)


def test_a_resident_set_that_cannot_be_read_leaves_the_reset_unjudged(tmp_path):
    # §∅: with no `VmRSS` there is nothing to compare the peak against. An unjudged reset keeps the
    # figure's plain meaning — a refusal is never invented out of a missing key.
    clear = tmp_path / "clear_refs"
    clear.write_text("")
    status = _status_file(tmp_path, "VmHWM:\t 4096 kB\n")
    assert capture.hwm_since_last_kb(status, str(clear)) == (4096, None)


def test_the_REAL_kernel_resets_the_peak_so_the_next_window_starts_low():
    # The contract the whole fix rests on, read from this process's own /proc: a 64 MiB spike that is
    # gone again shows in the window it happened in, and not in the next one.
    #
    # 🔴 TWO PREMISES THIS READS FROM THE HOST AND NEVER ASSERTS. The kernel has to honour the reset,
    # and the allocator has to hand the freed 64 MiB back to the kernel. Neither is this module's
    # business, and the gate's own mutation runner withheld one of them (the run named above), so a
    # premise the host declines is a SKIP that names it, never a red. The production reader now
    # DETECTS the first premise, which is what makes this skip a measurement instead of a shrug.
    before, why = capture.hwm_since_last_kb()
    if why is not None:
        pytest.skip(f"this host does not honour the peak reset: {why}")
    assert before is not None
    spike = bytearray(64 * 1024 * 1024)
    for i in range(0, len(spike), 4096):
        spike[i] = 1
    del spike
    during, why_during = capture.hwm_since_last_kb()
    rss = capture.proc_rss_kb(keys=("VmRSS",))["VmRSS"]
    after, why_after = capture.hwm_since_last_kb()
    if why_during is not None or why_after is not None:
        pytest.skip(f"this host does not honour the peak reset: {why_during or why_after}")
    assert rss is not None
    if during - rss < 60 * 1024:
        pytest.skip(f"the allocator kept the freed block: VmRSS {rss} kB under a window peak of {during} kB")
    assert during - after >= 60 * 1024, f"the reset did not take: {during} kB then {after} kB"


def test_the_line_carries_the_window_and_null_when_it_is_unmeasured():
    base = capture.mem_log_line(_snap())
    assert capture.mem_log_line(_snap(), 1234) == base + " · VmHWM since last line 1234 kB"
    assert capture.mem_log_line(_snap(), None) == base + " · VmHWM since last line null kB"


def test_a_refused_reset_rides_the_line_after_the_figure():
    line = capture.mem_log_line(_snap(), 4096, "VmHWM reset refused (PermissionError): x")
    assert line.endswith(" · VmHWM since last line 4096 kB · VmHWM reset refused (PermissionError): x")


def test_the_status_tick_logs_the_window_it_read(tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(capture, "hwm_since_last_kb", lambda: (777, "a reason"))
    pm = {"arenas": 3, "held": 3 * 1048576, "live": 2048, "reason": None}
    monkeypatch.setattr(capture.pymalloc_stats, "read", lambda: pm)
    with caplog.at_level("INFO"):
        _loop(monkeypatch, tmp_path)
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("mem: ")]
    # Every reason rides the END of the line, after every segment, so the window's reason now follows
    # CPython's arena segment (row 2026-10-18-cap-net-admin-makes-the-daemon-non-dumpable-…).
    assert len(lines) == 1
    assert lines[0].endswith(" · VmHWM since last line 777 kB · pymalloc arenas 3 held 3072 kB live 2 kB · a reason")
