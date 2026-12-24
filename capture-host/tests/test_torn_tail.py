# tepna-capture — tests/test_torn_tail.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE RESUME RULES, IN ONE PLACE. Many sites append to a file an earlier process left behind. The rule
# is one function, so its byte positions are pinned here, and the writers' own suites pin that they call it.

import ast
import asyncio
import builtins
import datetime as dt
import json
import os
import pathlib
import types

import pytest

import adapter_hci
import as11_clock
import as11_version
import ble_visibility
import capture
import cpap_events
import cpap_inventory_adapter
import cpap_lifecycle
import cpap_shadow_runner
import probe_ring_adv
import torn_tail
import writers
from torn_tail import BLOCK, cut_torn_tail, end_torn_line


@pytest.mark.parametrize(
    "prior, kept",
    [
        (b"", b""),
        (b"x", b""),  # no whole line: nothing an append may follow
        (b"\n", b"\n"),
        (b"a\n", b"a\n"),
        (b"a\nb", b"a\n"),
        (b"a\nb\n", b"a\nb\n"),
        (b"\nb", b"\n"),
    ],
)
def test_the_cut_keeps_every_whole_line_and_no_other_byte(tmp_path, prior, kept):
    p = tmp_path / "f.txt"
    p.write_bytes(prior)
    assert cut_torn_tail(str(p)) is (kept != b"")
    assert p.read_bytes() == kept


def test_an_ABSENT_file_is_not_a_resume_and_is_not_created(tmp_path):
    p = tmp_path / "none.txt"
    assert cut_torn_tail(str(p)) is False
    assert not p.exists()


@pytest.mark.parametrize("torn", [BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK, 2 * BLOCK + 1])
def test_a_torn_row_longer_than_a_block_is_cut_at_its_own_newline(tmp_path, torn):
    """The newline sits on, before and after a block edge, so each off-by-one keeps a wrong byte count."""
    p = tmp_path / "long.txt"
    p.write_bytes(b"head\nrow\n" + b"z" * torn)
    assert cut_torn_tail(str(p)) is True
    assert p.read_bytes() == b"head\nrow\n"


def test_a_long_file_with_NO_newline_is_emptied(tmp_path):
    p = tmp_path / "all-torn.txt"
    p.write_bytes(b"z" * (2 * BLOCK + 7))
    assert cut_torn_tail(str(p)) is False
    assert p.read_bytes() == b""


class _Counting:
    """A file object that counts the bytes read and the truncate calls."""

    def __init__(self, fh, log):
        self._fh, self._log = fh, log

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self._fh.close()

    def read(self, n):
        data = self._fh.read(n)
        self._log.append(("read", len(data)))
        return data

    def truncate(self, n):
        self._log.append(("truncate", n))
        return self._fh.truncate(n)

    def seek(self, *a):
        return self._fh.seek(*a)


def _counted(monkeypatch, path):
    log = []
    monkeypatch.setattr(torn_tail, "open", lambda *a, **k: _Counting(builtins.open(*a, **k), log), raising=False)
    cut_torn_tail(str(path))
    return log


def test_the_cost_is_ONE_BLOCK_whatever_the_file_size(tmp_path, monkeypatch):
    """The defect: a torn tail read the whole stream on the event loop (board #18909)."""
    p = tmp_path / "big.txt"
    p.write_bytes(b"a row of samples\n" * 40_000 + b"torn")
    whole = 17 * 40_000
    assert _counted(monkeypatch, p) == [("read", BLOCK), ("truncate", whole)]


def test_a_second_block_is_read_ALONE(tmp_path, monkeypatch):
    p = tmp_path / "two.txt"
    p.write_bytes(b"head\n" + b"z" * (BLOCK + 10))
    assert _counted(monkeypatch, p) == [("read", BLOCK), ("read", 15), ("truncate", 5)]
    p.write_bytes(b"head\n" + b"z" * (2 * BLOCK + 10))  # a block with bytes on BOTH sides of it
    assert _counted(monkeypatch, p) == [("read", BLOCK), ("read", BLOCK), ("read", 15), ("truncate", 5)]


def test_a_HEALTHY_tail_is_never_truncated(tmp_path, monkeypatch):
    """A captured byte is immutable: a file that needs no cut gets no write call."""
    p = tmp_path / "ok.txt"
    p.write_bytes(b"a\nb\n")
    assert _counted(monkeypatch, p) == [("read", 4)]


# ── each sidecar of a stream resumes by the same rule (#20011) ───────────────────────────────────────
_AT = dt.datetime(2026, 10, 4, 21, 30, 0)


def _seams(d):
    side = writers._SeamSidecar(str(d / "s_ECG.txt"), "ecg")
    side.feed(_AT, 1_000_000_000)
    return side


_SIDECARS = [
    pytest.param(_seams, "s_ECGSEAMS.txt", "# final stream=ecg ", id="seams"),
    pytest.param(
        lambda d: writers._RunSidecar(str(d / "s_PPG.txt"), "ppg", 30), "s_PPGRUNS.txt", "# runs=0 ", id="stuck"
    ),
    pytest.param(
        lambda d: writers._CounterGapSidecar(str(d / "s_MUSE.txt"), "muse"),
        "s_MUSERUNS.txt",
        "# final rule=counter-gap ",
        id="counter-gap",
    ),
    pytest.param(
        lambda d: writers._ClockGapSidecar(str(d / "s_SPO2.csv"), "spo2"),
        "s_SPO2RUNS.csv",
        "# final rule=clock-gap ",
        id="clock-gap",
    ),
]


@pytest.mark.parametrize("make, name, last", _SIDECARS)
def test_a_SIDECAR_resumes_after_its_last_whole_line(tmp_path, make, name, last):
    """The next line of a sidecar can be its close line. Fused with a torn row, no reader finds it."""
    (tmp_path / name).write_text("# head\nrow;1\nrow;2;to")
    make(tmp_path).close()
    lines = (tmp_path / name).read_text().splitlines()
    assert lines[:2] == ["# head", "row;1"]
    assert lines[-1].startswith(last)
    assert not any("row;2" in line for line in lines), lines  # a resumed seam file states its axis again


@pytest.mark.parametrize("make, name, last", _SIDECARS)
def test_a_SIDECAR_that_holds_only_a_torn_row_starts_again_with_its_header(tmp_path, make, name, last):
    (tmp_path / name).write_text("# hea")
    make(tmp_path).close()
    lines = (tmp_path / name).read_text().splitlines()
    assert lines[0].startswith("# stream=") and lines[-1].startswith(last)


def test_the_RR_sibling_resumes_after_its_last_whole_line(tmp_path):
    hr, rr = tmp_path / "s_HR.txt", tmp_path / "s_RR.txt"
    hr.write_text("head\nrow;1\n")
    rr.write_text("head\nrow;1\nrow;2;to")
    writers.StreamWriter(str(hr), "hr").close()
    assert rr.read_text() == "head\nrow;1\n"
    # a fresh HR file starts a fresh sibling, whatever an older sibling holds
    hr.unlink()
    writers.StreamWriter(str(hr), "hr").close()
    assert rr.read_text() == writers.StreamWriter.HEADERS["rr"] + "\n"


@pytest.mark.parametrize("prior, mode", [(None, "w"), (b"", "w"), (b"torn", "w"), (b"head\nrow\n", "a")])
def test_the_OXY_FRAME_log_opens_for_the_rule_and_registers_itself(tmp_path, monkeypatch, prior, mode):
    """The buffer bounds what a kill can lose, and `\\n` keeps the rows of a resumed file in one form. The
    exit deadline reads the registry to name each file that is still open, so the name must be there."""
    p = tmp_path / "s_OXYFRAME.csv"
    if prior is not None:
        p.write_bytes(prior)
    calls = []

    def spy(*a, **k):
        calls.append((a, k))
        return builtins.open(*a, **k)

    monkeypatch.setattr(writers, "open", spy, raising=False)
    w = writers.OxyFrameLogWriter(str(p), fsync=False)
    try:
        assert calls == [((str(p), mode), {"buffering": 65536, "newline": "\n"})]
        assert writers._OPEN_WRITERS[id(w)] == str(p)
        assert w._health.path == str(p)
    finally:
        w.close()
    assert id(w) not in writers._OPEN_WRITERS


def test_a_NEGATIVE_device_stamp_is_still_the_anchor_of_a_resumed_ECG_file(tmp_path):
    p = tmp_path / "s_ECG.txt"
    p.write_text("# timebase=x;5\n" + writers.StreamWriter.HEADERS["ecg"] + "\n2026-10-04T21:30:00.000;-7;0.0;1\n")
    w = writers.StreamWriter(str(p), "ecg")
    w.close()
    assert w._first_ns == -7


# ── the night's small evidence logs: each append comes after the cut ────────────────────────────────
WHEN = dt.datetime(2026, 12, 22, 23, 5, 0)


def _worn(root):
    return writers.append_worn_decision(root, WHEN, "O2R-01", "AA:BB:CC:DD:EE:01", True, "contact", "poll")


def _clocksync(root):
    return writers.append_clock_sync_event(root, WHEN, "H10-01", "AA:BB:CC:DD:EE:01", "synced")


def _starts(root):
    return writers.append_daemon_start(root, WHEN, pid=7, git="abc1234", dirty=False, adapter="hci0")


def _pmdneg(root):
    return writers.append_pmd_negotiation(
        root,
        WHEN,
        "H10-01",
        "AA:BB:CC:DD:EE:01",
        "ecg",
        requested=130,
        offered=[130],
        chosen=130,
        ack="ok",
        how="menu",
    )


@pytest.mark.parametrize(
    ("append", "name"),
    [
        (_worn, writers.WORN_NAME),
        (_clocksync, writers.CLOCKSYNC_NAME),
        (_starts, writers.STARTS_NAME),
        (_pmdneg, writers.PMDNEG_NAME),
    ],
)
def test_an_evidence_row_after_a_TORN_row_stands_on_its_own_line(tmp_path, append, name):
    """Two rows, the second torn by a kill, then a third: the tear costs one row and never two."""
    root = str(tmp_path)
    assert append(root)
    path = os.path.join(writers.night_dir(root, WHEN), name)
    whole = open(path, "rb").read()
    header, row = whole.splitlines(keepends=True)
    assert append(root)
    with open(path, "rb+") as fh:
        fh.truncate(len(whole) + len(row) // 2)
    assert append(root)
    assert open(path, "rb").read() == header + row + row


@pytest.mark.parametrize("append", [_worn, _clocksync, _starts, _pmdneg])
def test_an_evidence_log_with_a_torn_HEADER_only_gets_its_header_again(tmp_path, append):
    root = str(tmp_path)
    assert append(root)
    (path,) = [os.path.join(d, f) for d, _s, fs in os.walk(root) for f in fs]
    whole = open(path, "rb").read()
    with open(path, "rb+") as fh:
        fh.truncate(9)
    assert append(root)
    assert open(path, "rb").read() == whole


def test_the_ring_lifecycle_log_cuts_a_torn_row_before_it_resumes(tmp_path):
    path = tmp_path / "OXYLIFE.csv"
    kept = b"# device=O2R-01\nhost_wall;state\n1;live\n"
    path.write_bytes(kept + b"2;interr")
    w = writers.OxyLifeLogWriter(str(path), device="O2R-01")
    assert w.resumed is True
    w.close()
    assert path.read_bytes() == kept


def test_the_ring_lifecycle_log_with_no_whole_line_starts_again(tmp_path):
    path = tmp_path / "OXYLIFE.csv"
    path.write_bytes(b"# device=O2R")
    w = writers.OxyLifeLogWriter(str(path), device="O2R-01")
    assert w.resumed is False
    w.close()
    assert path.read_bytes().startswith(b"# device=O2R-01\nhost_wall;")


def _stream(path):
    return writers.StreamWriter(str(path), "ppg1", timebase="host")


def _seam(path):
    w = writers._SeamSidecar(str(path), "ppg")
    w.feed(dt.datetime(2026, 12, 22, 23, 0, 0), 1_000_000_000)
    return w


#: Each writer that puts a comment line above its column names, and the file that it writes.
COMMENT_FIRST = {
    "ring lifecycle": (lambda p: writers.OxyLifeLogWriter(str(p), device="O2R-01"), "X.txt"),
    "stuck runs": (lambda p: writers._RunSidecar(str(p), "ppg", 5), "XRUNS.txt"),
    "counter gaps": (lambda p: writers._CounterGapSidecar(str(p), "eeg"), "XRUNS.txt"),
    "clock gaps": (lambda p: writers._ClockGapSidecar(str(p), "spo2"), "XRUNS.txt"),
    "clock seams": (_seam, "XSEAMS.txt"),
    "ring optical stream": (_stream, "X.txt"),
}


@pytest.mark.parametrize("name", COMMENT_FIRST)
def test_a_file_with_a_torn_header_gets_its_header_on_the_resume(name, tmp_path):
    """The kill kept the comment and a part of the column names. The resume cut that part away, and no
    later process wrote the names, because the file was not empty."""
    make, file_name = COMMENT_FIRST[name]
    make(tmp_path / "X.txt").close()
    path = tmp_path / file_name
    comment, header = path.read_bytes().split(b"\n")[:2]
    assert comment.startswith(b"#") and not header.startswith(b"#"), "the control: the shape of a whole file"
    path.write_bytes(comment + b"\n" + header[:6])
    make(tmp_path / "X.txt").close()
    lines = path.read_bytes().split(b"\n")
    assert lines[:2] == [comment, header]
    # A second resume finds the names, so they stand one time and the comment stands one time.
    make(tmp_path / "X.txt").close()
    lines = path.read_bytes().split(b"\n")
    assert (lines.count(header), lines.count(comment)) == (1, 1)


@pytest.mark.parametrize(
    "body, owed",
    [
        (b"", True),
        (b"# a\n", True),
        (b"# a\n# b\n", True),
        (b"# a\nt;v\n", False),
        (b"t;v\n# a later note\n", False),
        (b"\n", False),
    ],
)
def test_the_header_is_owed_only_while_each_line_is_a_comment(body, owed, tmp_path):
    path = tmp_path / "x"
    path.write_bytes(body)
    assert torn_tail.header_absent(str(path)) is owed


# ── the journals: opened again for each row, or at each start of the daemon ─────────────────────────


@pytest.mark.parametrize(
    "prior, kept",
    [
        (b"", b""),
        (b"x", b"x\n"),
        (b"\n", b"\n"),
        (b"a\n", b"a\n"),
        (b"a\nb", b"a\nb\n"),
        ("é".encode(), "é\n".encode()),
    ],
)
def test_the_end_of_a_torn_line_adds_one_newline_and_drops_no_byte(tmp_path, prior, kept):
    p = tmp_path / "f.jsonl"
    p.write_bytes(prior)
    end_torn_line(str(p))
    assert p.read_bytes() == kept


def test_the_end_of_a_torn_line_creates_no_file(tmp_path):
    end_torn_line(str(tmp_path / "none.jsonl"))
    assert os.listdir(tmp_path) == []


def _adapter(d):
    assert adapter_hci.append_rows(str(d), ["1;hci0;row"])


def _clock(d):
    s = as11_clock.ClockSidecar(str(d / "c.csv"))
    s.write("2026-08-24T23:00:00", 1000.0, "2026-08-24T23:21:00Z", 2260.0, -1260.0)
    s.close()


def _version(d):
    async def link(*_a):
        raise ConnectionError

    log = as11_version.VersionLog(str(d / "v.csv"), get_version=link)
    asyncio.run(log.read(None, None, None, None, 1000.0))


def _lifecycle(d):
    move = types.SimpleNamespace(as_row=lambda: "s1;as11;idle;connecting")
    cpap_lifecycle.LiveLifecycle(d / "l.csv")._record(move)


def _session(d):
    s = cpap_shadow_runner.SessionSidecar(str(d / "s.csv"))
    s.write(cpap_shadow_runner.UnreachableRow(5, "X"))
    s.close()


def _wedge(d):
    capture._wedge_fire_record(str(d), "h10", "no-stream", "TimeoutError")


@pytest.mark.parametrize("append", [_adapter, _clock, _version, _lifecycle, _session, _wedge])
@pytest.mark.parametrize("left", ["part of the row", "part of the header"])
def test_a_journal_of_columns_cuts_a_torn_row_before_the_next_one(tmp_path, monkeypatch, append, left):
    """A last number that lost a digit still reads as a number, so the torn row cannot stay in the file."""
    monkeypatch.setattr(capture, "_now", lambda: dt.datetime(2026, 8, 24, 23, 0, tzinfo=dt.UTC))
    append(tmp_path)
    (path,) = tmp_path.iterdir()
    whole = path.read_bytes()
    assert whole.count(b"\n") == 2  # one header and one row
    path.write_bytes(whole[:-2] if left == "part of the row" else whole[:5])
    append(tmp_path)
    assert path.read_bytes() == whole


def _visibility(d):
    ble_visibility.append_record(str(d / "b.jsonl"), {"v": 1})


def _events(d):
    r = cpap_events.EventRecorder(str(d / "e.jsonl"))
    r.note({"a": 1}, host_epoch=5.0)
    r._fh.close()


def _inventory(d):
    res = {"ok": False, "reason": "no-spool"}
    cpap_inventory_adapter.write_reports(res, qc_path=str(d.parent / "qc.json"), journal_path=str(d / "j.jsonl"))


def _job(d):
    capture._cpap_write_job(str(d), {"state": "queued"})


def _probe(d):
    s = probe_ring_adv.JsonlSink(str(d / "p.jsonl"))
    s._fh.write('{"a": 1}\n')
    s._fh.close()


@pytest.mark.parametrize("append", [_visibility, _events, _inventory, _job, _probe])
def test_a_journal_of_json_lines_keeps_the_row_that_follows_a_torn_one(tmp_path, append):
    root = tmp_path / "root"
    root.mkdir()
    append(root)
    (path,) = [p for p in root.rglob("*") if p.is_file()]
    whole = path.read_bytes()
    assert whole.count(b"\n") == 1
    path.write_bytes(whole[:-3])
    append(root)
    assert path.read_bytes() == whole[:-3] + b"\n" + whole


@pytest.mark.parametrize(
    "module, make",
    [(as11_clock, as11_clock.ClockSidecar), (cpap_shadow_runner, cpap_shadow_runner.SessionSidecar)],
    ids=["clock", "session"],
)
def test_a_sidecar_keeps_its_path_and_never_translates_a_newline(tmp_path, monkeypatch, module, make):
    """The torn-tail rule looks for one byte, so the file must end its lines with that byte on each system."""
    asked = []

    def spy(path, mode, **kw):
        asked.append((path, mode, kw))
        return open(path, mode, **kw)

    monkeypatch.setattr(module, "open", spy, raising=False)
    path = str(tmp_path / "s.csv")
    side = make(path)
    side._fh.close()
    assert side.path == path
    assert asked == [(path, "a", {"buffering": 1, "newline": "\n"})]


def test_the_quality_report_keeps_its_two_space_layout(tmp_path):
    qc = tmp_path / "qc.json"
    cpap_inventory_adapter.write_reports(
        {"ok": False, "reason": "no-spool"}, qc_path=str(qc), journal_path=str(tmp_path / "j.jsonl")
    )
    text = qc.read_text()
    assert text == json.dumps(json.loads(text), indent=2)
    assert text.startswith('{\n  "')


def test_a_probe_row_that_cannot_be_written_names_its_file_and_its_cause(tmp_path):
    said = []
    log = types.SimpleNamespace(warning=lambda *a, **kw: said.append((a, kw)))
    assert adapter_hci.append_rows(str(tmp_path / "absent"), ["r"], log=log) is False
    ((args, kw),) = said
    assert args[0] % args[1:] == "could not append ADAPTERHCI.csv — the probe still happened"
    assert kw == {"exc_info": True}


def test_a_harvest_job_written_after_a_torn_one_is_the_job_that_a_restart_reads(tmp_path):
    """The reader takes the last row that parses, so a fused row gave the restart an older state."""
    for state in ("queued", "running"):
        capture._cpap_write_job(str(tmp_path), {"state": state})
    path = pathlib.Path(capture._cpap_job_path(str(tmp_path)))
    path.write_bytes(path.read_bytes()[:-4])
    capture._cpap_write_job(str(tmp_path), {"state": "completed"})
    assert capture._cpap_read_job(str(tmp_path)) == {"state": "completed"}


RULES = {"cut_torn_tail", "end_torn_line", "_truncate_torn_tail"}
#: Files that open for append with no rule of this module, each with its reason.
NO_RULE = {
    "cpap_edf_writer.py": "it appends only after its own whole write, and a failed write starts the file again",
    "cpap_spool.py": "the spool ledger is a unit of its own",
    "night_verdicts.py": "it makes an empty file for a sample and writes no row",
    "torn_tail.py": "it holds the rule, and its append is the newline that ends a torn line",
}


def _scoped(node, scope="<module>"):
    """(scope, node) for each node under `node`, with the INNERMOST function as its scope."""
    for child in ast.iter_child_nodes(node):
        yield scope, child
        named = isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef)
        yield from _scoped(child, child.name if named else scope)


def _targets(call):
    """(path, mode) of each reading of an `open` call: `open(p, m)`, `gzip.open(p, m)` and `p.open(m)`.

    An `open` with a dot can be a method of a device link, so there the mode must be a text."""
    dotted = isinstance(call.func, ast.Attribute)
    if getattr(call.func, "attr", getattr(call.func, "id", None)) != "open":
        return
    args = [*call.args, *(k.value for k in call.keywords if k.arg == "mode")]
    pairs = list(zip(args[:1], args[1:2], strict=False))
    if dotted:
        pairs += [(call.func.value, a) for a in args[:1]]
    yield from ((path, mode) for path, mode in pairs if not dotted or isinstance(mode, ast.Constant))


def _can_append(mode, held):
    """True when a mode can append. `held` is what the function assigns to each name. A name that it does
    not assign can hold anything, so it counts."""
    if isinstance(mode, ast.Name):
        return mode.id not in held or any(_can_append(value, {}) for value in held[mode.id])
    words = [n.value for n in ast.walk(mode) if isinstance(n, ast.Constant) and isinstance(n.value, str)]
    return any("a" in w and set(w) <= set("abt+") for w in words)


def _appends(tree):
    """(function, has a rule) for each `open` that can append.

    A rule counts when it names the SAME path as the `open`, in the same function, and stands BEFORE it."""
    nodes = list(_scoped(tree))
    calls = [(scope, n) for scope, n in nodes if isinstance(n, ast.Call)]
    held: dict = {}
    for scope, n in nodes:
        for target in n.targets if isinstance(n, ast.Assign) else []:
            if isinstance(target, ast.Name):
                held.setdefault(scope, {}).setdefault(target.id, []).append(n.value)
    ruled = [
        (scope, ast.dump(c.args[0]), (c.lineno, c.col_offset))
        for scope, c in calls
        if c.args and getattr(c.func, "attr", getattr(c.func, "id", None)) in RULES
    ]
    for scope, c in calls:
        for path, mode in _targets(c):
            if _can_append(mode, held.get(scope, {})):
                here = (c.lineno, c.col_offset)
                yield scope, any((s, p) == (scope, ast.dump(path)) and at < here for s, p, at in ruled)


def test_each_file_that_opens_for_append_applies_one_of_the_two_rules():
    here = pathlib.Path(torn_tail.__file__).parent
    seen, without = 0, {}
    for p in sorted(here.glob("*.py")):
        tree = ast.parse(p.read_text(encoding="utf-8"))
        # A file of the mutation tool holds each mutant as a function of its own, so a census of it is no answer.
        # The test reads the function NAMES: `mutation_diff.py` has the same word in its text and is a real file.
        if any(isinstance(n, ast.FunctionDef) and n.name.endswith("__mutmut_orig") for n in ast.walk(tree)):
            pytest.skip(f"{p.name} is a generated file of mutants")
        for fn, ruled in _appends(tree):
            seen += 1
            if not ruled:
                without.setdefault(p.name, set()).add(fn)
    assert seen >= 25  # a scan that finds no site proves nothing
    assert set(without) == set(NO_RULE), without


def test_the_scan_sees_an_append_with_no_rule():
    src = "def f(p, r):\n    open(p, 'a' if r else 'w')\ndef g(p):\n    torn_tail.end_torn_line(p)\n    open(p, 'ab')\n"
    assert list(_appends(ast.parse(src))) == [("f", False), ("g", True)]


@pytest.mark.parametrize(
    ("body", "want"),
    [
        pytest.param("torn_tail.end_torn_line(q)\n open(p, 'a')", [False], id="the rule is on another path"),
        pytest.param("open(p, 'a')\n torn_tail.end_torn_line(p)", [False], id="the rule comes after the open"),
        pytest.param("open(p, mode='a')", [False], id="the mode is a keyword"),
        pytest.param("open(p, encoding='utf-8', mode='a')", [False], id="the mode is a later keyword"),
        pytest.param("p.open('a')", [False], id="a path method"),
        pytest.param("p.open(mode='ab')", [False], id="a path method with a keyword"),
        pytest.param("gzip.open(p, 'ab')", [False], id="the open of a module"),
        pytest.param("open(p, how)", [False], id="the mode is an argument"),
        pytest.param(
            "how = 'w'\n how = 'ab' if q else how\n open(p, how)", [False], id="a name that can hold an append"
        ),
        pytest.param("how = 'r+b' if q else 'wb'\n open(p, how)", [], id="a name that holds no append"),
        pytest.param("open(p, 'a+b')", [False], id="a plus before the b"),
        pytest.param(
            "def g():\n  torn_tail.end_torn_line(p)\n open(p, 'a')", [False], id="the rule is in an inner function"
        ),
        pytest.param("torn_tail.end_torn_line(p)\n p.open('a')", [True], id="a ruled path method"),
        pytest.param("torn_tail.end_torn_line(self.p)\n open(self.p, mode='a')", [True], id="a ruled attribute path"),
        pytest.param("open(p)\n open(p, 'rb')\n p.open()\n open(p, 'w', encoding='ascii')", [], id="no append"),
        pytest.param("link.open(p, how)\n link.open(how)", [], id="the open of a device link"),
        pytest.param("cal.open('calendar')\n web.open(make('a b'))", [], id="a word that is no mode"),
    ],
)
def test_the_scan_judges_each_form_of_an_append(body, want):
    assert list(_appends(ast.parse(f"def f(p, q, how, self):\n {body}\n"))) == [("f", w) for w in want]


def test_the_scan_sees_an_append_at_module_scope():
    assert list(_appends(ast.parse("open(P, 'a')\n"))) == [("<module>", False)]
    assert list(_appends(ast.parse("torn_tail.cut_torn_tail(P)\nopen(P, 'a')\n"))) == [("<module>", True)]
