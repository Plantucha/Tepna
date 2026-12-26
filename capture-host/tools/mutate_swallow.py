#!/usr/bin/env python3
# tepna-capture — tools/mutate_swallow.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# WHICH SURVIVING MUTANTS ARE A FAKE'S FAULT — the plumbing for `mutation_swallow.py`.
#
# Residue `2026-09-20-fake-accepts-and-drops-is-suite-wide` recorded two greps that disagreed (58/35 vs
# 24/29 files) and said: derive the population from mutation SURVIVORS, not from syntax. This tool does
# that. It reads the gate's own survivor records (`mutation-diff.json` artifacts, one per CI run, or any
# JSON with a `survivors` list), selects each module's tests exactly as the gate does
# (`mutation_sweep.select_tests`), and reports THREE numbers side by side so neither can be quoted as
# the other: swallowing FAKES (the grep-shaped population), call-argument SURVIVORS, and the
# intersection — survivors ATTRIBUTABLE to a swallowed argument, each with the fake's file and line.
#
# ⚠️ A survivor in an artifact is a survivor AS SEEN BY THAT RUN. Artifacts come from failing and
# intermediate runs too, so a row here may have been killed since; the row is where to LOOK, not a
# verdict that the mutant is still alive. Re-run the gate on the module to settle it.
#
#   python3 tools/mutate_swallow.py <artifact.json|dir> [...]   # report
#   python3 tools/mutate_swallow.py … --json                     # machine-readable
#   python3 tools/mutate_swallow.py --selftest                   # the plants
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))

import mutation_swallow as M  # noqa: E402
from mutation_sweep import select_tests  # noqa: E402


def load_survivors(paths: list[str]) -> tuple[list[dict], list[tuple[str, str, bool]]]:
    """Every `survivors[]` record under the given files/directories (recursing into dirs for *.json),
    and every file that gave none: `(path, reason, named)`.

    `named` is True for a file the caller named on the command line, False for one a directory scan
    found. A named file that did not load used to vanish with no word, so a typo in a path read as a
    corpus with fewer survivors. `main` refuses a named one and annotates a scanned one."""
    out: list[dict] = []
    unread: list[tuple[str, str, bool]] = []
    for p in paths:
        pp = Path(p)
        named = not pp.is_dir()
        files = sorted(pp.rglob("*.json")) if not named else [pp]
        for f in files:
            try:
                d = json.loads(f.read_text(encoding="utf-8"))
            except OSError as e:
                unread.append((str(f), f"unreadable ({type(e).__name__})", named))
                continue
            except ValueError:
                unread.append((str(f), "not JSON", named))
                continue
            if not (isinstance(d, dict) and isinstance(d.get("survivors"), list)):
                unread.append((str(f), "no survivors[] list", named))
                continue
            out.extend(r for r in d["survivors"] if isinstance(r, dict))
    return out, unread


def selections(modules: set[str], tests_dir: Path) -> dict[str, dict[str, str]]:
    """The gate's own test selection per module — `{module: {test path: text}}`."""
    cands = [(f"tests/{t.name}", t.read_text(encoding="utf-8")) for t in sorted(tests_dir.glob("test_*.py"))]
    by_path = dict(cands)
    return {
        m: {k: by_path[k] for k, _ in [(k, None) for k in select_tests(cands, m[:-3])[0]] if k in by_path}
        for m in modules
    }


def report(r: M.Attribution) -> str:
    lines = [
        f"mutate-swallow: {r['survivors']} unique survivor(s) read · {r['call_argument']} sit inside a call argument · "
        f"{r['attributable']} ATTRIBUTABLE to a swallowing fake in the module's own selection",
        f"  of these, {r['owner_named']} on a fake whose owner the call names; for "
        f"{r['attributable'] - r['owner_named']} the text does not name the owner, so the fake may be of another object",
        f"  not attributed, because the only fakes of that name are on another standard module: {r['owner_other']}",
        f"  candidate fakes (grep-shaped population, NOT a defect count): {sum(r['candidates'].values())} across "
        f"{len(r['candidates'])} test file(s)",
        f"  setattr bindings with two defs of the fake name in one scope (no attribution): {r['ambiguous']}",
    ]
    by: dict[tuple[str, str], list[dict]] = {}
    for row in r["rows"]:
        by.setdefault((row["module"], row["callee"]), []).append(row)
    for (mod, callee), rows in sorted(by.items(), key=lambda kv: -len(kv[1])):
        fakes = sorted(
            {(f["test"], f["line"], f["shape"], ",".join(f["unused"])) for row in rows for f in row["fakes"]}
        )
        lines.append(f"  ▸ {mod} → {callee}(): {len(rows)} survivor(s) on {sorted({row['arg'] for row in rows})}")
        for t, ln, shape, unused in fakes:
            lines.append(f"      fake at {t}:{ln} ({shape}) swallows {unused}")
    if not r["rows"]:
        lines.append("  (no survivor attributable to a swallowed argument in this corpus)")
    return "\n".join(lines)


def selftest() -> int:
    fails: list[str] = []

    def check(name: str, cond: bool) -> None:
        if not cond:
            fails.append(name)

    # the residue's own example: a kwarg-swallowing BleakClient lambda and a no-op sleep
    test_text = (
        "import asyncio\n"
        "def test_x(monkeypatch):\n"
        "    monkeypatch.setattr(mod, 'BleakClient', lambda addr, **kw: FakeClient())\n"
        "    monkeypatch.setattr(asyncio, 'sleep', _nosleep)\n"
        "async def _nosleep(secs):\n"
        "    return None\n"
        "class FakeFh:\n"
        "    def seek(self, *a, **k):\n"
        "        return 0\n"
        "    def write(self, data):\n"
        "        self.buf.append(data)\n"
    )
    fakes = M.swallowing_fakes(test_text)
    names = {(f["name"], f["shape"]) for f in fakes}
    check("setattr lambda swallowing **kw is found", ("BleakClient", "setattr-lambda") in names)
    check("setattr def whose param is never read is found", ("sleep", "setattr-def") in names)
    check("fake method with *a/**k unread is found", ("seek", "def") in names)
    check("a method that READS its parameter is NOT a swallower", not any(f["name"] == "write" for f in fakes))
    check("the test function itself is never listed", not any(f["name"] == "test_x" for f in fakes))
    # call-argument detection on the gate's key shape
    ca = M.call_argument_of("client = BleakClient(addr, timeout=20.0)", "client = BleakClient(addr, timeout=21.0)")
    check("keyword argument mutation is located", ca == {"callee": "BleakClient", "kind": "kw", "which": "timeout"})
    ca2 = M.call_argument_of("    _t.seek(-1, 2)", "    _t.seek(+1, 2)")
    check(
        "positional argument mutation on an indented line is located",
        ca2 == {"callee": "seek", "kind": "pos", "which": 0},
    )
    check("a callee change is NOT an argument mutation", M.call_argument_of("x = f(1)", "x = g(1)") is None)
    check("a non-call mutation is None", M.call_argument_of("if a > b:", "if a >= b:") is None)
    check(
        "a `return` fragment parses",
        M.call_argument_of("return int(x, 10)", "return int(x, 11)") == {"callee": "int", "kind": "pos", "which": 1},
    )
    # attribution: the intersection, and each negative control
    surv = [
        {
            "module": "mod.py",
            "key": "-client = BleakClient(addr, timeout=20.0) | +client = BleakClient(addr, timeout=21.0)",
        },
        {"module": "mod.py", "key": "-await asyncio.sleep(0.5) | +await asyncio.sleep(1.5)"},
        {"module": "mod.py", "key": "-fh.write(data) | +fh.write(None)"},
        {"module": "mod.py", "key": "-if a > b: | +if a >= b:"},
        {
            "module": "other.py",
            "key": "-client = BleakClient(addr, timeout=20.0) | +client = BleakClient(addr, timeout=21.0)",
        },
        {
            "module": "mod.py",
            "key": "-client = BleakClient(addr, timeout=20.0) | +client = BleakClient(addr, timeout=21.0)",
        },  # duplicate
    ]
    r = M.attribute(surv, {"mod.py": {"tests/test_mod.py": test_text}, "other.py": {}})
    check("survivors are deduplicated by (module, key)", r["survivors"] == 5)
    check("four survivors sit in a call argument (BleakClient ×2 modules, sleep, write)", r["call_argument"] == 4)
    check(
        "two are attributable (BleakClient timeout, sleep secs); write reads its arg; other.py has no fakes",
        r["attributable"] == 2,
    )
    check(
        "the row names the fake's file and line",
        bool(r["rows"])
        and r["rows"][0]["fakes"][0]["test"] == "tests/test_mod.py"
        and r["rows"][0]["fakes"][0]["line"] == 3,
    )
    check("candidates are counted per file beside the attribution", r["candidates"] == {"tests/test_mod.py": 3})
    # a survivor whose callee is faked ONLY in a test outside the module's selection is NOT attributed
    r2 = M.attribute(surv[:1], {"mod.py": {}, "zzz.py": {"tests/test_zzz.py": test_text}})
    check(
        "a fake outside the module's selection cannot have let the mutant survive",
        r2["attributable"] == 0 and r2["call_argument"] == 1,
    )
    check("parse_key rejects a malformed key", M.parse_key("no separator") is None and M.parse_key("+a | -b") is None)
    check("swallowing_fakes tolerates unparseable text", M.swallowing_fakes("def (:") == [])
    # a removed argument is located at the END of a call too, for the two kinds of argument
    check(
        "the removal of the last positional argument is located",
        M.call_argument_of("link.send(a, b)", "link.send(a,)") == {"callee": "send", "kind": "pos", "which": 1},
    )
    check(
        "the removal of a keyword argument is located",
        M.call_argument_of("C(addr, timeout=5)", "C(addr)") == {"callee": "C", "kind": "kw", "which": "timeout"},
    )
    # a fake name resolves in the scope of its setattr, not to the last def of that name in the file
    scoped = (
        "def test_seek(monkeypatch):\n"
        "    def fake(*a, **k):\n"
        "        return 0\n"
        "    monkeypatch.setattr(fh, 'seek', fake)\n"
        "def test_tell(monkeypatch):\n"
        "    def fake(pos, whence):\n"
        "        return pos + whence\n"
        "    monkeypatch.setattr(fh, 'tell', fake)\n"
    )
    check(
        "each setattr reads the def of its own test",
        [(f["name"], f["unused"]) for f in M.swallowing_fakes(scoped)] == [("seek", ["a", "k"])],
    )
    n = 22
    if fails:
        print("\n".join("  ✗ " + f for f in fails))
        print(f"{len(fails)} failed of {n}")
        return 1
    print(f"all {n} selftests passed")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("paths", nargs="*", help="mutation-diff.json artifacts or directories of them")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args(argv)
    if a.selftest:
        return selftest()
    if not a.paths:
        ap.error("give at least one artifact or directory (or --selftest)")
    surv, unread = load_survivors(a.paths)
    for path, why, named in unread:
        print(f"mutate-swallow: {'refused' if named else 'skipped'} {path}: {why}", file=sys.stderr)
    if any(named for _, _, named in unread):
        print("mutate-swallow: a named artifact did not load — refusing", file=sys.stderr)
        return 2
    if not surv:
        print("mutate-swallow: read 0 survivors — nothing to attribute, refusing", file=sys.stderr)
        return 2
    # `attribute` counts only a record that carries the gate's `module` and `key` as strings. A corpus
    # whose records carry neither read as "0 unique survivors" and exited 0, so it refuses here.
    gated = [s for s in surv if isinstance(s.get("module"), str) and isinstance(s.get("key"), str)]
    if not gated:
        print(
            f"mutate-swallow: none of {len(surv)} survivor record(s) carries the gate's module and key — refusing",
            file=sys.stderr,
        )
        return 2
    modules = {s["module"] for s in gated}
    sel = selections(modules, HERE / "tests")
    bare = sorted(m for m in modules if not sel[m])
    for m in bare:
        print(f"mutate-swallow: selected no test for {m} — no fake of its can be read", file=sys.stderr)
    if len(bare) == len(modules):
        # No selected test means no fake was read, so "0 attributable" would measure nothing.
        print("mutate-swallow: selected 0 tests for every module — refusing", file=sys.stderr)
        return 2
    r = M.attribute(surv, sel)
    print(json.dumps(r, indent=2) if a.json else report(r))
    return 0


if __name__ == "__main__":  # pragma: no cover — the entry point; main() is tested directly
    sys.exit(main())
