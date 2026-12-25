# tepna-capture — tests/test_mutation_hygiene.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE GATE FOR THE CLASS THAT MADE `capture.py` UNMEASURABLE.
#
# A test that reads a mutatable module's SOURCE breaks against mutmut's generated file, which holds
# every mutant inline (see tests/_srcscan.py for the four shapes and which of them break). mutmut then
# reports **"failed to collect stats"** and the WHOLE MODULE comes back unmeasurable — a message that
# reads as an environment problem, not a test failure.
#
# `capture.py` had FOUR such scans in its test selection. It sat at 1 % measured in
# `audits/MUTATION-AUDIT-FINDINGS-2026-08-02.md` partly because of them, and fixing one was enough to
# get a measurement while three more waited. That is exactly the shape that needs a gate rather than a
# fix: the cost is paid by whoever runs the audit NEXT, months later, and it does not look like their
# fault.
#
# This is a hygiene assertion about the SUITE, not about capture-host behaviour.

from __future__ import annotations

import ast
import re
from collections.abc import Iterable
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
TESTS = HERE / "tests"

# Reading source through this helper is the sanctioned route: it is an ordinary read on real source and
# skips on a generated file.
SANCTIONED = "module_source("

# `tools/mutate.py` drops these whole files instead, which is the blunter alternative. Kept in sync so
# the gate does not flag a file the driver already excludes.
DRIVER_EXCLUDED = {"test_no_deprecated_apis.py"}

# ENUMERATING PATH IDIOMS IS A LOSING GAME — the first two versions of this gate proved it twice. It
# was anchored on `open(` (which `[^)]*` could not get past `os.path.dirname(__file__)`), then on
# `"..", "capture.py"` joins — and `test_charging_state.py` reaches the module a third way entirely:
#
#     open(__file__.replace("tests/test_charging_state.py", "capture.py"))
#
# Both narrow versions passed while SIX more offenders sat in the tree, and the module stayed
# unmeasurable. So the rule keys on WHAT IS BEING READ, not on how the path is spelled: a read call on
# a line that names a mutatable module. The test file's own `"tests/test_x.py"` self-reference is
# stripped first, or every `__file__.replace(...)` line matches itself.
#
# This over-flags by design — a line reading `monitor.html` that merely mentions a module name would be
# caught. That is the right direction: the remedy is to route through the helper, which is harmless on
# real source, whereas a miss leaves a module silently unmeasurable.
READ_CALL = re.compile(r"\bopen\s*\(|\.read_text\s*\(|inspect\.getsource")

# ⚠️ THE MODULE-OBJECT FORM NAMES NO FILE, so the filename match below cannot see it. `READ_CALL` fires
# on `inspect.getsource(capture)`, but the line contains no `"capture.py"` literal, so `named` comes
# back empty and the most natural way to write the offence walks straight through the gate. Measured
# 2026-08-30: two such scans (`test_capture_runners.py`, `test_webmon_settings_contract.py`) sat in
# `capture.py`'s selection with this test GREEN, which is exactly the silent unmeasurability the gate
# exists to prevent — and the reason `capture.py`'s audit could not collect a baseline.
#
# The bare identifier is the whole signal: `inspect.getsource(capture)` hands mutmut the generated
# module and breaks, while `inspect.getsource(capture.foo)` bounds on ONE function and is fine. So the
# dot is the discriminator, and it is a property of the call rather than a list anyone has to maintain.
MODULE_OBJ = re.compile(r"inspect\.getsource\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)")
SELF_REF = re.compile(r"""["']tests/test_[a-z_0-9]+\.py["']""")

# ⚠️ AND THE ALIAS FORM NAMES NO FILE EITHER. `Path(rc.__file__).read_text(...)` carries no `"radioclock.py"`
# literal and no `inspect.getsource`, so both shapes above miss it — and the read still hands back the
# mutmut-generated module. Measured 2026-10-30 (residue
# `2026-10-30-the-mutation-hygiene-scan-misses-a-read-through-a-module-alias`): that exact read in
# `test_radioclock.py` made all 8 selected globs report 0 tested mutants, 0 of 1221 decided, and
# `mutate_diff` refused with NOT_RUN while THIS gate stayed green.
#
# `__file__` on an imported module is the whole signal, and the import statement says which module the
# name is bound to, so nothing here is a list anyone maintains. A `__file__` used to build a cwd or a
# PYTHONPATH is not a read and never reaches this check — the callee decides that, above.


def _mutatable_modules() -> set[str]:
    """Every module `tools/mutate.py` would mutate — the ones whose source gets a generated twin."""
    skip = {"probe_oxyii_ppg.py", "probe_polar_onboard.py", "ppg_grid_check.py", "adapter_ab.py"}
    return {p.name for p in HERE.glob("*.py") if p.name not in skip}


def _module_aliases(tree: ast.Module, mods: set[str]) -> dict[str, str]:
    """`{bound name: module file}` for every `import <m>` / `import <m> as <a>` of a mutatable module.

    The BOUND name is the key, because that is what the read spells: `import radioclock as rc` makes
    `rc.__file__` the offence and `radioclock` appears nowhere in it."""
    out: dict[str, str] = {}
    for node in ast.walk(tree):
        if not isinstance(node, ast.Import):
            continue
        for a in node.names:
            if f"{a.name}.py" in mods:
                out[a.asname or a.name] = f"{a.name}.py"
    return out


def _file_attr(call: ast.Call, aliases: dict[str, str]) -> tuple[str, str] | None:
    """`(bound name, module file)` when the call reads a module's `__file__`, else `None`."""
    for sub in ast.walk(call):
        if isinstance(sub, ast.Attribute) and sub.attr == "__file__" and isinstance(sub.value, ast.Name):
            mod = aliases.get(sub.value.id)
            if mod is not None:
                return sub.value.id, mod
    return None


# ⚠️ AND THE LOADER FORM NAMES A MODULE, NOT A FILE. `capture.__loader__.get_source("capture")` carries
# neither `"capture.py"` nor `getsource(capture)` nor `__file__`, so all three shapes above miss it.
# Measured 2026-12-23: that read, twice in `test_heap_probe.py`, counted a call in the generated
# module and got a number no source holds, so 0 mutants were checked while THIS gate stayed green.
#
# The callee is compared WHOLE, on the AST: `get_source` is also the start of `ast.get_source_segment`,
# which reads no module.


def _loader_source(call: ast.Call, aliases: dict[str, str], mods: set[str]) -> str | None:
    """The module file a `<loader>.get_source(<module name>)` call reads, else `None`.

    The argument decides, whatever the loader is: a string names the module, and so does the
    `__name__` of an imported one."""
    if not (isinstance(call.func, ast.Attribute) and call.func.attr == "get_source"):
        return None
    for arg in [*call.args, *(k.value for k in call.keywords)]:
        if isinstance(arg, ast.Constant) and isinstance(arg.value, str) and arg.value + ".py" in mods:
            return arg.value + ".py"
        if isinstance(arg, ast.Attribute) and arg.attr == "__name__" and isinstance(arg.value, ast.Name):
            return aliases.get(arg.value.id)
    return None


# ⚠️ AND A PATH CONSTANT SPLITS THE NAME FROM THE READ. `CAP = os.path.join(HERE, "capture.py")` at module
# level names the module and reads nothing; `_read(CAP)` in a test reads and names nothing, and the read
# itself (`open(p)`) sits in a helper that names neither. Each call alone is clean, so all the shapes
# above miss it. Measured 2026-12-25 (#25941): `test_monitor_pi_card.py` counted a call site in the
# generated `capture.py` of PR #8916 and got a number no source holds, so 0 of 42 mutants were checked
# while THIS gate stayed green.
#
# The constant is the signal: a module-level name bound to a built path (a call or a `/` join, never a
# bare string or a tuple of names) that names a mutatable module. Any call that takes that name as an
# argument is flagged, whatever its callee, because the helper that reads it can be called anything.
# The name counts as a positional argument, a keyword argument (`_read(p=CAP)`) or the receiver of a
# method (`CAP.read_text()`, `CAP.open()` on a `Path`); the binding counts plain or annotated
# (`CAP: str = ...`). Tern #25992 found the last three missing from the first cut.
# This over-flags in the same direction as the rest of the gate: a call that only tests the path
# (`os.path.exists(CAP)`) is caught too, and the remedy, `module_source`, costs nothing on real source.
# ⚠️ NAMED LIMITS: an f-string path (`f"{HERE}/capture.py"`) holds the name without its quotes, so the
# filename match cannot see it; and a constant bound inside a function is out of scope. Neither form
# is in the suite today.


def _path_constants(tree: ast.Module, src: str, mods: set[str]) -> dict[str, str]:
    """`{name: module file}` for each module-level `NAME = <built path naming a mutatable module>`."""
    out: dict[str, str] = {}
    for node in tree.body:
        if isinstance(node, ast.Assign):
            targets = node.targets
        elif isinstance(node, ast.AnnAssign) and node.value is not None:
            targets = [node.target]
        else:
            continue
        if not isinstance(node.value, (ast.Call, ast.BinOp)):
            continue
        seg = ast.get_source_segment(src, node.value) or ""
        if SANCTIONED in seg:
            continue
        probe = SELF_REF.sub('""', seg)
        named = sorted(m for m in mods if f'"{m}"' in probe or f"'{m}'" in probe)
        if not named:
            continue
        for t in targets:
            if isinstance(t, ast.Name):
                out[t.id] = named[0]
    return out


# The three read shapes the gate keys on, as CALL names. Kept beside `READ_CALL` (the text form) because
# the AST scan below matches on the call's own callee, not on the whole segment — an outer call that
# merely CONTAINS a read (`json.loads(open(...).read())`) must not be reported twice.
READ_CALLEES = {"open", "read_text", "getsource"}


def raw_reads(src: str, mods: set[str]) -> list[tuple[int, str]]:
    """Every raw read of a mutatable module in one test file's source: `[(lineno, reason)]`.

    ⚠️ STATEMENT-SCOPED VIA `ast`, NOT PER PHYSICAL LINE — residue `2026-09-17-mutation-hygiene-misses-
    a-split-read`. The per-line scan saw a `READ_CALL` with no module name on one line and a module
    name with no read call on the next, and reported nothing; #2589 shipped exactly that read, and a
    sweep on 2026-09-21 found THREE more already live (`test_seam_sidecar.py` ×2 on `writers.py`,
    `test_writers.py` on `webmon.py`) — 3 of the suite's 8 multi-line read calls targeted a mutatable
    module, and all three passed the gate. The unit is now the CALL: `ast.get_source_segment` hands back
    the whole `open(os.path.join(..., \n "writers.py"))` expression however it is wrapped.

    ⚠️ This keeps the PER-STATEMENT exemption the per-line design was written for, and does not widen it
    back to per-file: `SANCTIONED` is looked for inside the call's own text, so one routed read still
    exempts nothing but itself. Comments fall out for free — `ast` does not see them — which is what the
    `line.lstrip().startswith("#")` guard used to do by hand."""
    out: list[tuple[int, str]] = []
    tree = ast.parse(src)
    aliases = _module_aliases(tree, mods)
    consts = _path_constants(tree, src, mods)
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        passed = [*node.args, *(k.value for k in node.keywords)]
        if isinstance(node.func, ast.Attribute):
            passed.append(node.func.value)  # the receiver: `CAP.read_text()`
        held = [a.id for a in passed if isinstance(a, ast.Name) and a.id in consts]
        if held and not (isinstance(node.func, ast.Name) and node.func.id == "module_source"):
            out.append(
                (
                    node.lineno,
                    f"reads {consts[held[0]]} via the path constant `{held[0]}` — the constant names "
                    f"the module and the call names no file, so neither alone is seen",
                )
            )
            continue
        loaded = _loader_source(node, aliases, mods)
        if loaded is not None:
            out.append(
                (
                    node.lineno,
                    f"reads {loaded} via a loader's `get_source` — names a module and no file, so "
                    f"the filename match below cannot see it",
                )
            )
            continue
        f = node.func
        callee = f.id if isinstance(f, ast.Name) else f.attr if isinstance(f, ast.Attribute) else ""
        if callee not in READ_CALLEES:
            continue
        seg = ast.get_source_segment(src, node) or ""
        if SANCTIONED in seg or not READ_CALL.search(seg):
            continue
        probe = SELF_REF.sub('""', seg)
        named = [m for m in mods if f'"{m}"' in probe or f"'{m}'" in probe]
        if named:
            out.append((node.lineno, f"reads {named[0]} directly"))
            continue
        obj = MODULE_OBJ.search(probe)
        if obj and f"{obj.group(1)}.py" in mods:
            out.append(
                (
                    node.lineno,
                    f"reads {obj.group(1)}.py via the module object "
                    f"`inspect.getsource({obj.group(1)})` — names no file, so the "
                    f"filename match above cannot see it",
                )
            )
            continue
        alias = _file_attr(node, aliases)
        if alias is not None:
            out.append(
                (
                    node.lineno,
                    f"reads {alias[1]} via the module alias `{alias[0]}.__file__` — names no "
                    f"file, so the filename match above cannot see it either",
                )
            )
    return out


def test_no_test_reads_a_mutatable_module_source_raw():
    """Every source scan of a mutatable module must go through `tests/_srcscan.module_source`.

    The failure this prevents is silent and expensive: mutmut reports the module as "failed to collect
    stats", which looks like a broken environment, and the module is simply never measured. Four such
    scans existed in `capture.py`'s selection when this gate was written."""
    mods = _mutatable_modules()
    offenders = []
    for t in sorted(TESTS.glob("test_*.py")):
        if t.name in DRIVER_EXCLUDED:
            continue
        for n, why in raw_reads(t.read_text(encoding="utf-8"), mods):
            offenders.append(f"{t.name}:{n} {why}")
    assert not offenders, (
        "read a mutatable module's source via tests/_srcscan.module_source(), which skips on a "
        "mutmut-generated file — a raw read makes the whole module unmeasurable and reports it as "
        "'failed to collect stats':\n  " + "\n  ".join(offenders)
    )


def test_the_gate_sees_a_read_split_across_lines():
    """THE PLANT for residue `2026-09-17-mutation-hygiene-misses-a-split-read`: the exact read #2589
    shipped, wrapped across two lines, must be reported — and the single-line spelling must be reported
    at the same line, so the two are one offence with two layouts. A comment naming the module is not
    an offence, a routed read is not, and a read of a NON-mutatable file is not. Each negative is a
    control that the positive cannot pass vacuously."""
    mods = {"capture.py", "writers.py"}
    split = (
        "import os\n"
        "def test_x():\n"
        "    src = open(os.path.join(os.path.dirname(__file__), '..',\n"
        "                            'capture.py')).read()\n"
    )
    assert [n for n, _ in raw_reads(split, mods)] == [3], raw_reads(split, mods)
    # …and the per-line scan the gate used to run genuinely misses it (the mechanism, not a story)
    perline = [
        n
        for n, line in enumerate(split.split("\n"), 1)
        if READ_CALL.search(line) and any(f"'{m}'" in line for m in mods)
    ]
    assert perline == [], "the per-line scan now catches a split read — this plant is stale"
    joined = (
        "import os\ndef test_x():\n    src = open(os.path.join(os.path.dirname(__file__), '..', 'capture.py')).read()\n"
    )
    assert [n for n, _ in raw_reads(joined, mods)] == [3]
    assert raw_reads("# reads capture.py here\nx = 1\n", mods) == []
    assert raw_reads("from tests._srcscan import module_source\nsrc = module_source(\n    'capture.py')\n", mods) == []
    assert raw_reads("js = open(os.path.join(d,\n    '..', 'ecgdex-dsp.js')).read()\n", mods) == []
    assert raw_reads("import inspect, capture\nsrc = inspect.getsource(\n    capture)\n", mods) != []
    assert raw_reads("import inspect, capture\nsrc = inspect.getsource(\n    capture.run_polar)\n", mods) == []


def test_the_gate_sees_a_read_through_a_module_alias():
    """THE PLANT for residue `2026-10-30-the-mutation-hygiene-scan-misses-a-read-through-a-module-alias`:
    the exact read #4126 shipped. It made all 8 selected globs report 0 of 1221 mutants decided, and
    `mutate_diff` refused with NOT_RUN, while THIS gate stayed green.

    The mechanism is asserted beside the finding: the alias read carries no filename literal and no
    `inspect.getsource(<module>)`, so both earlier shapes genuinely miss it. Four negatives keep the
    positive from passing vacuously — an alias of a module nobody mutates, a `__file__` that builds a
    path instead of reading it, the test file's own `__file__`, and the routed call."""
    mods = {"capture.py", "radioclock.py", "nightqc.py"}
    aliased = "import radioclock as rc\ndef test_x():\n    src = Path(rc.__file__).read_text()\n"
    hits = raw_reads(aliased, mods)
    assert [n for n, _ in hits] == [3], hits
    assert "radioclock.py" in hits[0][1], hits  # the MODULE, which the read never spells
    assert "rc.__file__" in hits[0][1], hits  # and the alias, which is what the author has to find
    # the mechanism, not a story: neither earlier shape can see this read
    assert not any(f"'{m}'" in aliased or f'"{m}"' in aliased for m in mods), "it names no file"
    assert MODULE_OBJ.search(aliased) is None, "and hands no module object to inspect.getsource"
    # the plain spelling is the same offence
    plain = "import nightqc\ndef t():\n    s = open(nightqc.__file__).read()\n"
    assert [n for n, _ in raw_reads(plain, mods)] == [3]
    # an alias of a module the gate does not mutate is not an offence: nothing is unmeasurable
    assert raw_reads("import probe_oxyii_ppg as p\ndef t():\n    s = open(p.__file__).read()\n", mods) == []
    # a `__file__` that builds a path is not a read — the CALLEE decides, so cwd and PYTHONPATH pass
    assert raw_reads("import nightqc\ndef t():\n    run(c, cwd=os.path.dirname(nightqc.__file__))\n", mods) == []
    # the test file's own source is not a mutatable module
    assert raw_reads("def t():\n    s = open(__file__).read()\n", mods) == []
    # and the routed call stays silent
    assert raw_reads("import nightqc\ndef t():\n    s = module_source('nightqc.py')\n", mods) == []


def test_the_gate_sees_a_read_through_a_module_loader():
    """THE PLANT: the exact read `test_heap_probe.py` held twice. Under mutmut it hands back the
    generated module, so a count over it is wrong and the run stops before the first mutant.

    The mechanism is asserted beside the finding: none of the earlier shapes can see this read."""
    mods = {"capture.py", "writers.py"}
    src = 'import capture\ndef test_x():\n    src = capture.__loader__.get_source("capture")\n'
    hits = raw_reads(src, mods)
    assert [n for n, _ in hits] == [3], hits
    assert "capture.py" in hits[0][1] and "get_source" in hits[0][1], hits
    assert READ_CALL.search(src) is None and MODULE_OBJ.search(src) is None, "an earlier shape sees it"
    assert "capture.py" not in src and "__file__" not in src, "it names no file"
    # the same read, spelled three more ways
    assert [n for n, _ in raw_reads("s = loader.get_source(\n    fullname='writers')\n", mods)] == [1]
    assert [n for n, _ in raw_reads("import capture as c\ns = c.__loader__.get_source(c.__name__)\n", mods)] == [2]
    assert [n for n, _ in raw_reads("s = capture.__spec__.loader.get_source('capture')\n", mods)] == [1]
    # controls: a longer name that starts the same way, a module nobody mutates, and the routed call
    assert raw_reads("import ast\ns = ast.get_source_segment('capture', node)\n", mods) == []
    assert raw_reads("s = json.__loader__.get_source('json')\n", mods) == []
    assert raw_reads("s = store.get_source(7)\n", mods) == []  # a number names no module
    assert raw_reads("import json\ns = json.__loader__.get_source(json.__name__)\n", mods) == []
    assert raw_reads("s = _srcscan.module_source('capture.py')\n", mods) == []


def test_the_gate_sees_a_read_through_a_path_constant():
    """THE PLANT: the exact read `test_monitor_pi_card.py` held five times (#25941). The constant names
    the module and reads nothing; the call reads through a helper and names no file. Under mutmut the
    count came back wrong and 0 of 42 `capture.py` mutants were checked.

    The mechanism is asserted beside the finding: each half alone is clean to every earlier shape."""
    mods = {"capture.py", "writers.py"}
    src = (
        "import os\n"
        "HERE = os.path.dirname(os.path.abspath(__file__))\n"
        'CAP = os.path.join(HERE, "capture.py")\n'
        "def _read(p):\n"
        "    return open(p).read()\n"
        "def test_x():\n"
        "    assert _read(CAP).count('x') == 2\n"
    )
    hits = raw_reads(src, mods)
    assert [n for n, _ in hits] == [7], hits
    assert "capture.py" in hits[0][1] and "`CAP`" in hits[0][1], hits
    # each half alone is clean: the helper's `open(p)` names no module, and the constant reads nothing
    assert raw_reads(src.replace("_read(CAP)", "_read(OTHER)"), mods) == []
    # the same read, spelled three more ways
    assert [n for n, _ in raw_reads('W = Path(HERE) / "writers.py"\nW.read_text()\nopen(W)\n', mods)] == [2, 3]
    assert [n for n, _ in raw_reads('CAP = os.path.join(HERE, "capture.py")\nsrc = open(CAP).read()\n', mods)] == [2]
    assert [n for n, _ in raw_reads('CAP = os.path.join(\n    HERE, "capture.py")\nx = scan(CAP)\n', mods)] == [3]
    # the receiver of a method, a keyword argument, and an annotated binding (Tern #25992)
    assert [n for n, _ in raw_reads('W = Path(HERE) / "writers.py"\nsrc = W.open().read()\n', mods)] == [2]
    assert [n for n, _ in raw_reads('CAP = os.path.join(HERE, "capture.py")\nx = _read(p=CAP)\n', mods)] == [2]
    assert [n for n, _ in raw_reads('CAP: str = os.path.join(HERE, "capture.py")\nx = _read(CAP)\n', mods)] == [2]
    assert raw_reads("CAP: str\nx = _read(CAP)\n", mods) == [], "a bare annotation binds no path"
    # controls: a non-mutatable file, a bare name string, a tuple of names, and the routed read
    assert raw_reads('MON = os.path.join(HERE, "monitor.html")\nx = _read(MON)\n', mods) == []
    assert raw_reads('MODULE = "capture.py"\nx = plant(MODULE)\n', mods) == []
    assert raw_reads('MODS = ("capture.py", "writers.py")\nx = scan(MODS)\n', mods) == []
    assert raw_reads('SRC = module_source("capture.py")\nx = scan(SRC)\n', mods) == []
    assert raw_reads('def t():\n    CAP = os.path.join(HERE, "capture.py")\n    _read(CAP)\n', mods) == [], (
        "a local constant is out of scope: the rule reads module-level bindings only"
    )


def test_the_helper_actually_skips_on_a_generated_file(tmp_path, monkeypatch):
    """The guard itself, asserted rather than assumed — an ungated guard is the thing this suite keeps
    finding. A file carrying mutmut's marker must skip; an ordinary one must be returned."""
    import pytest

    import tests._srcscan as ss

    monkeypatch.setattr(ss, "HERE", tmp_path)
    (tmp_path / "real.py").write_text("x = 1\n", encoding="utf-8")
    assert ss.module_source("real.py") == "x = 1\n"

    (tmp_path / "gen.py").write_text("def x_f__mutmut_orig(): pass\n", encoding="utf-8")
    with pytest.raises(BaseException) as e:  # pytest.skip raises Skipped, not Exception
        ss.module_source("gen.py")
    assert "mutmut" in str(e.value) or e.typename == "Skipped"
    # The skip must be allowed at MODULE level: `test_ring_acc_recording.py` calls the helper at import.
    # Without the flag pytest turns the skip into a collection ERROR, and under mutate_diff's `-x` that
    # is "failed to collect stats" for the whole capture.py run (#2209/#2214 mutation jobs, 2026-09-05).
    # `Skipped` carries the flag as an attribute; the previous assertion accepted either form.
    assert getattr(e.value, "allow_module_level", False) is True


def test_a_module_level_scan_of_a_generated_file_is_a_skip_not_a_collection_error(tmp_path):
    """The failure as it actually happened, reproduced end to end: a test file that scans a mutatable
    module at import time, collected by a REAL pytest against a file carrying mutmut's marker. This must
    collect as SKIPPED. The pre-fix helper made it a collection error — pytest's message is literally
    'Using pytest.skip outside of a test will skip the entire module' — which mutate_diff (running -x)
    reports as 'failed to collect stats' and refuses on. Run in a subprocess because the property under
    test is pytest's collection behaviour, not the helper's return value."""
    import shutil
    import subprocess
    import sys

    root = tmp_path / "repo"
    (root / "tests").mkdir(parents=True)
    shutil.copy(HERE / "tests" / "_srcscan.py", root / "tests" / "_srcscan.py")
    (root / "gen.py").write_text("def x_f__mutmut_orig(): pass\n", encoding="utf-8")
    (root / "tests" / "test_scan.py").write_text(
        "from _srcscan import module_source\n"
        "SRC = module_source('gen.py')\n"  # module scope — the shape test_ring_acc_recording uses
        "def test_x():\n    assert 'mutmut' in SRC\n",
        encoding="utf-8",
    )
    r = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-x",
            "-p",
            "no:cacheprovider",
            "--rootdir",
            str(root),
            str(root / "tests" / "test_scan.py"),
        ],
        cwd=str(root / "tests"),
        capture_output=True,
        text=True,
        timeout=120,
    )
    out = r.stdout + r.stderr
    assert "error" not in out.lower() and "allow_module_level" not in out, out
    # exit 5 = "no tests collected" — the one file in this run skipped whole, which is the intent; a
    # collection error exits 2 (and mutmut's `-x` run dies with it). Alongside real tests, exit is 0.
    assert r.returncode == 5 and "1 skipped" in out, out


# ── A FILESYSTEM NAME FROM THE BUILTIN `hash()` IS A FLAKE WITH A 1-IN-N FACE ─────────────────────
#
# `test_solid_night_inputs.py` named three temporary directories `f"out-{abs(hash(where)) % 9999}"`.
# Python randomises its string hash per process, so two of the three names collide about once in 3400
# runs. The second `mkdir()` then raises FileExistsError and the red names a test that holds no
# defect. Osprey measured one on 2026-11-11, on a base merge that re-ran every check against an
# already-green PR, which is the most expensive place to meet a 1-in-3400 flake.
#
# The detector walks the AST rather than matching a pattern, because this file's own history proved
# that enumerating path idioms loses: the value can reach a name through a join, an f-string or a
# variable three lines later. A call to the BUILTIN is the whole offence, so the gate reads the call
# and never what the value touches.
#
# A test that genuinely needs the builtin — a hashability assertion, say — declares its site here.
# `DRIVER_EXCLUDED` above is the same shape: an escape by declaration, never a silent pass.
SANCTIONED_HASH_SITES: set[str] = set()


def builtin_hash_calls(src: str) -> list[int]:
    """Line numbers of every call to the builtin `hash()`.

    `hashlib.sha256(...)`, `selection_hash(...)` and `obj.hash()` are different functions: the first
    two are stable across processes and the third is an attribute call. Only a bare name `hash` that
    is CALLED is the per-process randomised builtin."""
    lines = []
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "hash":
            lines.append(node.lineno)
    return sorted(lines)


def unsanctioned_hash_sites(sources: Iterable[tuple[str, str]], sanctioned: set[str]) -> list[str]:
    """`sources` is an iterable of `(name, source)` pairs, so the gate streams a 12 MB tree one file
    at a time and a control plants its own pair in memory."""
    out = []
    for name, src in sources:
        for n in builtin_hash_calls(src):
            site = f"{name}:{n}"
            if site in sanctioned:
                continue
            out.append(site)
    return out


def test_no_test_derives_anything_from_the_builtin_hash():
    """The suite-wide assertion. One site existed when this gate was written and the same commit
    converted it to the datum it was already formatting two loops above."""
    sources = ((t.name, t.read_text(encoding="utf-8")) for t in sorted(TESTS.glob("test_*.py")))
    offenders = unsanctioned_hash_sites(sources, SANCTIONED_HASH_SITES)
    assert not offenders, (
        "the builtin hash() is randomised per process, so a name derived from it collides at a rate "
        "nobody reads off the test. Derive the name from the loop index or from the datum, or "
        "declare the site in SANCTIONED_HASH_SITES:\n  " + "\n  ".join(offenders)
    )


def test_the_gate_sees_the_shape_it_was_written_for_and_three_lookalikes_pass():
    """THE PLANT, in the layout that shipped, plus one layout no line-oriented matcher would catch.
    Each negative is a control: without them the positive could pass by flagging everything."""
    assert builtin_hash_calls('d = tmp / f"out-{abs(hash(where)) % 9999}"\n') == [1]
    assert builtin_hash_calls("d = (\n    tmp\n    / str(\n        hash(w)\n    )\n)\n") == [4]
    assert builtin_hash_calls("import hashlib\nx = hashlib.sha256(b'a').hexdigest()\n") == []
    assert builtin_hash_calls("x = selection_hash(['a'])\n") == []
    assert builtin_hash_calls("x = obj.hash()\n") == []
    assert builtin_hash_calls("hash = 3\nx = hash\n") == []


def test_a_declared_site_is_the_only_way_past_the_gate():
    """The allowlist must work and must be exact. A declared site passes, the same line in another
    file does not, and an empty allowlist reports the plant — so the filter cannot pass vacuously."""
    planted = [("test_x.py", "x = hash('a')\n")]
    assert unsanctioned_hash_sites(planted, set()) == ["test_x.py:1"]
    assert unsanctioned_hash_sites(planted, {"test_x.py:1"}) == []
    assert unsanctioned_hash_sites(planted, {"test_y.py:1"}) == ["test_x.py:1"]
    assert unsanctioned_hash_sites([], set()) == []
