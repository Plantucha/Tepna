# tepna-capture — mutation_swallow.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# SURVIVORS ATTRIBUTABLE TO A SWALLOWED ARGUMENT — the population residue
# `2026-09-20-fake-accepts-and-drops-is-suite-wide` said nobody had.
#
# A test double that ACCEPTS an argument and drops it is indistinguishable from one that CHECKS it, so
# every mutant of that argument survives while coverage reads 100 %. The residue's two syntax greps
# (58/35 files by one pattern, 24/29 by another) count CANDIDATES — fakes that swallow — and a fake that
# legitimately does not care about a kwarg is correct code. The population that is a DEFECT is the
# intersection: a surviving mutant whose change sits inside an argument of a call, where the module's own
# test selection fakes that callee with a signature that never reads the argument. This module computes
# that intersection from the mutation gate's own survivor records; `tools/mutate_swallow.py` is the
# plumbing that feeds it artifacts and test files.
#
# Pure: every function takes text or records and returns data. No filesystem, no subprocess.
from __future__ import annotations

import ast
import sys
import textwrap
from typing import TypedDict

from mutation_diff import function_of_mutant

__all__ = ["CallArg", "Fake", "Attribution", "parse_key", "call_argument_of", "swallowing_fakes", "attribute"]


class CallArg(TypedDict):
    callee: str
    kind: str  # "pos" | "kw"
    which: int | str  # positional index or keyword name


class Fake(TypedDict):
    name: str  # the callee the fake stands in for
    line: int
    shape: str  # "def" | "lambda" | "setattr-lambda" | "setattr-def"
    unused: list[str]  # parameters the body never reads (the swallowed ones)
    owner: str | None  # what the test puts the fake on: the object of a `setattr`, or the class of a method


class Attribution(TypedDict):
    survivors: int
    call_argument: int
    attributable: int
    owner_named: int  # attributable, and at least one fake has the owner that the call names
    owner_other: int  # not attributable: each fake of that name is on ANOTHER standard module
    rows: list[dict]  # one per attributable survivor: module, function, key, callee, arg, owner_named, fakes[]
    ambiguous: int  # `setattr` bindings whose fake name has two defs in one scope: no fake row, counted here
    candidates: dict  # test file → count of swallowing fakes (the grep-shaped population, stated beside)


def parse_key(key: str) -> tuple[str, str] | None:
    """A survivor `key` is `-<before> | +<after>` (one changed line each side). None when it is not."""
    # Split on ` | +` — the AFTER side always starts with `+`, and a BEFORE line can itself contain
    # ` | ` (a bitwise or, a table row), so a bare ` | ` split would cut the wrong place.
    if not key.startswith("-"):
        return None
    i = key.find(" | +")  # the FIRST such bar: the before line is one source line and cannot contain it
    if i == -1:
        return None
    return key[1:i], key[i + 4 :]


def _parse_line(line: str) -> ast.AST | None:
    """Parse ONE source line as a statement, wrapping it so a fragment (`return x`, `elif …`, an
    indented body line) still parses. Four wrappers, tried in order; None when none parses."""
    s = textwrap.dedent(line)
    if s.rstrip().endswith(":"):
        s = s + "\n    pass"  # a header line (`if …:`, `elif …:`, `def …:`) needs a body to parse
    for wrap in (
        s,
        "def _f():\n    " + s.replace("\n", "\n    "),
        "async def _f():\n    " + s.replace("\n", "\n    "),
        "def _f():\n    if True:\n        pass\n    " + s.replace("\n", "\n    "),
    ):
        try:
            return ast.parse(wrap)
        except SyntaxError:
            continue  # this wrapper did not fit the fragment — the next one may; None only after all four
    return None


def _callee_name(f: ast.expr) -> str | None:
    if isinstance(f, ast.Name):
        return f.id
    if isinstance(f, ast.Attribute):
        return f.attr
    return None


def _owner_name(e: ast.expr | None) -> str | None:
    """The last name of an owner expression: `asyncio` and `M.asyncio` both give `asyncio`."""
    return _callee_name(e) if e is not None else None


def _call_owner(f: ast.expr) -> str | None:
    return _owner_name(f.value) if isinstance(f, ast.Attribute) else None


def _plain(owner: str) -> str:
    """`FakeClient`, `_client` and `client` are one owner: a fake class has the name of what it stands for."""
    s = owner.replace("_", "").lower()
    for word in ("fake", "stub", "mock", "dummy"):
        s = s.replace(word, "")
    return s


def owner_match(call: str | None, fake: str | None) -> bool | None:
    """True: the two texts name one owner. False: they name two different standard modules. None: the
    texts do not decide.

    🔴 NONE IS NOT FALSE. `d.get(k)` can reach a fake `get` of the class `Store`, and the line cannot say
    what `d` holds. Only two names of the standard library are two objects for certain, so no other pair
    is refused, and the report counts the undecided ones apart."""
    if call is None or fake is None:
        return None
    if _plain(call) == _plain(fake) != "":
        return True
    if call in sys.stdlib_module_names and fake in sys.stdlib_module_names:
        return False
    return None


def _removed_argument(tb: ast.AST, ta: ast.AST) -> tuple[CallArg, str | None] | None:
    """The ONE argument of one call that `after` no longer has, or None when no single removal turns
    `before` into `after`.

    The mutator removes each argument of a call that has more than one. A pairwise compare cannot see
    a removal at the end, because `zip` stops at the shorter list: `send(a, b)` → `send(a,)` and the
    removal of `timeout=5` both read as "no argument changed" (board #27085). So this takes each
    argument out of the BEFORE tree in turn and asks whether the whole tree then equals AFTER. The
    answer is exact at every position, it names the argument that went, and it does not depend on
    what the removed argument holds (a call inside it changes the call count, which the pairing
    below refuses)."""
    want = ast.dump(ta)
    for call in [n for n in ast.walk(tb) if isinstance(n, ast.Call)]:
        callee = _callee_name(call.func)
        if callee is None:
            continue
        args, kws = call.args, call.keywords
        for i, _ in enumerate(args):
            call.args = args[:i] + args[i + 1 :]
            hit = ast.dump(tb) == want
            call.args = args
            if hit:
                return {"callee": callee, "kind": "pos", "which": i}, _call_owner(call.func)
        for j, kw in enumerate(kws):
            call.keywords = kws[:j] + kws[j + 1 :]
            hit = ast.dump(tb) == want
            call.keywords = kws
            if hit:
                return {"callee": callee, "kind": "kw", "which": kw.arg or "**"}, _call_owner(call.func)
    return None


def call_argument_of(before: str, after: str) -> CallArg | None:
    """`_locate` without the owner of the call."""
    found = _locate(before, after)
    return None if found is None else found[0]


def _locate(before: str, after: str) -> tuple[CallArg, str | None] | None:
    """Where the mutation sits, and the last name before the callee (`asyncio` in `asyncio.sleep(1)`), when it sits INSIDE AN ARGUMENT of a call whose callee is unchanged.

    A REMOVED argument is found first, at any position. Otherwise this walks both lines' trees in
    parallel (a mutation changes a value, not the shape — any other shape change returns None rather
    than guessing) and reports the innermost changed Call's differing argument."""
    tb, ta = _parse_line(before), _parse_line(after)
    if tb is None or ta is None:
        return None
    removed = _removed_argument(tb, ta)
    if removed is not None:
        return removed
    # Pair the CALLS by walk order, not every node: `f(data)` → `f(None)` swaps a Name (which carries a
    # `ctx` child) for a Constant (which does not), so whole-tree node counts differ while the call
    # structure is identical. Pairing calls keeps that mutation visible.
    nb = [n for n in ast.walk(tb) if isinstance(n, ast.Call)]
    na = [n for n in ast.walk(ta) if isinstance(n, ast.Call)]
    if len(nb) != len(na):
        return None
    best: tuple[CallArg, str | None] | None = None
    for b, a in zip(nb, na):
        if ast.dump(b) == ast.dump(a):
            continue
        if ast.dump(b.func) != ast.dump(a.func):
            continue  # the CALLEE changed — that is not an argument mutation
        callee = _callee_name(b.func)
        if callee is None:
            continue
        for i, (x, y) in enumerate(zip(b.args, a.args)):
            if ast.dump(x) != ast.dump(y):
                best = {"callee": callee, "kind": "pos", "which": i}, _call_owner(b.func)
        for kx, ky in zip(b.keywords, a.keywords):
            if ast.dump(kx) != ast.dump(ky):
                best = {"callee": callee, "kind": "kw", "which": kx.arg or "**"}, _call_owner(b.func)
    # the LAST differing Call in walk order is the innermost (ast.walk is breadth-first: parents first)
    return best


def _params(args: ast.arguments) -> list[str]:
    names = [a.arg for a in args.posonlyargs + args.args + args.kwonlyargs]
    if args.vararg:
        names.append(args.vararg.arg)
    if args.kwarg:
        names.append(args.kwarg.arg)
    return [n for n in names if n not in ("self", "cls")]


def _unused(params: list[str], body: list[ast.stmt] | ast.expr) -> list[str]:
    nodes: list[ast.AST] = list(body) if isinstance(body, list) else [body]
    used = {n.id for stmt in nodes for n in ast.walk(stmt) if isinstance(n, ast.Name)}
    return [p for p in params if p not in used]


def _setattr_target(call: ast.Call) -> str | None:
    """`monkeypatch.setattr(obj, "name", fake)` / `setattr(obj, "name", fake)` → "name"."""
    f = call.func
    if not ((isinstance(f, ast.Attribute) and f.attr == "setattr") or (isinstance(f, ast.Name) and f.id == "setattr")):
        return None
    if len(call.args) >= 2 and isinstance(call.args[1], ast.Constant) and isinstance(call.args[1].value, str):
        return call.args[1].value
    return None


_Def = ast.FunctionDef | ast.AsyncFunctionDef


def _scopes(tree: ast.AST) -> tuple[dict[int, dict[str, list[_Def]]], dict[int, tuple[int, ...]]]:
    """The defs of each scope, and for each Call the scopes a name in it resolves through.

    `defs[scope][name]` lists every def of that name whose nearest scope is `scope`. `chain[id(call)]`
    is the function that holds the call, then each function around it, then the module. A class body
    holds its methods and is in no chain: a method is not a name that a function can read. Scopes are
    keyed by `id` of their node, the module by `id(tree)`."""
    defs: dict[int, dict[str, list[_Def]]] = {}
    chain: dict[int, tuple[int, ...]] = {}

    def visit(node: ast.AST, home: int, around: tuple[int, ...]) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                defs.setdefault(home, {}).setdefault(child.name, []).append(child)
                visit(child, id(child), (id(child),) + around)
            elif isinstance(child, ast.ClassDef):
                visit(child, id(child), around)
            else:
                if isinstance(child, ast.Call):
                    chain[id(child)] = around
                visit(child, home, around)

    visit(tree, id(tree), (id(tree),))
    return defs, chain


def _scan_fakes(test_text: str) -> tuple[list[Fake], int]:
    """`swallowing_fakes` plus the count of `setattr` bindings it could not resolve to ONE def."""
    try:
        tree = ast.parse(test_text)
    except SyntaxError:
        return [], 0
    out: list[Fake] = []
    bound: set[int] = set()
    ambiguous = 0
    # defs first, in a pass of their own: a `setattr(mod, "x", fake)` may precede `def fake` in the file.
    # A NAME RESOLVES IN ITS SCOPE. One table for the whole file kept the LAST def of each name, and a
    # test file has a local `def fake` in each test: the binding of one test then read the parameters
    # of another test's def, which lost a row or wrote a false one (board #27085).
    defs, chain = _scopes(tree)
    method_of = {id(d): c.name for c in ast.walk(tree) if isinstance(c, ast.ClassDef) for d in c.body}
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            unused = _unused(_params(node.args), node.body)
            if unused and not node.name.startswith("test_"):
                out.append(
                    {
                        "name": node.name,
                        "line": node.lineno,
                        "shape": "def",
                        "unused": unused,
                        "owner": method_of.get(id(node)),
                    }
                )
        elif isinstance(node, ast.Assign) and isinstance(node.value, ast.Lambda) and len(node.targets) == 1:
            t = node.targets[0]
            name = t.id if isinstance(t, ast.Name) else t.attr if isinstance(t, ast.Attribute) else None
            unused = _unused(_params(node.value.args), node.value.body)
            if name and unused:
                # `obj.name = lambda …` names its owner; `name = lambda …` in a class body has the class
                owner = _call_owner(t) if isinstance(t, ast.Attribute) else method_of.get(id(node))
                out.append({"name": name, "line": node.lineno, "shape": "lambda", "unused": unused, "owner": owner})
        elif isinstance(node, ast.Call):
            target = _setattr_target(node)
            if target is None or len(node.args) < 3:
                continue
            fake = node.args[2]
            owner = _owner_name(node.args[0])
            if isinstance(fake, ast.Lambda):
                unused = _unused(_params(fake.args), fake.body)
                if unused:
                    out.append(
                        {
                            "name": target,
                            "line": node.lineno,
                            "shape": "setattr-lambda",
                            "unused": unused,
                            "owner": owner,
                        }
                    )
            elif isinstance(fake, ast.Name):
                # the nearest scope that holds the name decides, as Python does: the function of the
                # call first, then each function around it, then the module
                found = [defs[s][fake.id] for s in chain[id(node)] if s in defs and fake.id in defs[s]]
                if not found:
                    continue
                if len(found[0]) > 1:
                    ambiguous += 1  # two defs of the name in one scope: which one is bound is not readable
                    continue
                d = found[0][0]
                unused = _unused(_params(d.args), d.body)
                if unused:
                    out.append(
                        {"name": target, "line": node.lineno, "shape": "setattr-def", "unused": unused, "owner": owner}
                    )
                    bound.add(d.lineno)
    # A def that a setattr binds to a callee is ONE fake, reported under the callee's name — drop its
    # bare-def row so the candidate count does not carry the same swallower twice.
    return [f for f in out if not (f["shape"] == "def" and f["line"] in bound)], ambiguous


def swallowing_fakes(test_text: str) -> list[Fake]:
    """Every fake in one test file whose signature accepts a parameter its body never reads.

    Four spellings, all keyed on the NAME the fake stands in for: `def seek(self, *a, **k)`, a method of
    a fake class; `seek = lambda *a, **k: 0`; `monkeypatch.setattr(mod, "seek", lambda *a, **k: 0)`;
    `monkeypatch.setattr(mod, "seek", fake_fn)` where `fake_fn` is the def in scope at that call. A
    fake whose every parameter is read is NOT listed — it may still be wrong, but it is not a
    swallower. A name with two defs in one scope gives no row; `attribute` counts those."""
    return _scan_fakes(test_text)[0]


def attribute(survivors: list[dict], tests_by_module: dict[str, dict[str, str]]) -> Attribution:
    """The intersection. `survivors`: gate records with `module` + `key`; `tests_by_module`: for each
    module, `{test path: text}` — the SELECTION the gate ran, not the whole suite, because a fake in a
    test the gate never ran cannot have let the mutant survive."""
    rows: list[dict] = []
    n_call = n_named = n_other = 0
    fakes_cache: dict[str, list[Fake]] = {}
    candidates: dict[str, int] = {}
    ambiguous = 0
    for tests in tests_by_module.values():
        for path, text in tests.items():
            if path not in fakes_cache:
                fakes_cache[path], unresolved = _scan_fakes(text)
                ambiguous += unresolved
                if fakes_cache[path]:
                    candidates[path] = len(fakes_cache[path])
    # The function is part of the identity, because two functions can hold one equal line. A record of an
    # old artifact can name no function: it goes last, and it adds nothing where a named one has its lines.
    named: list[tuple[str, str, str]] = []
    unnamed: list[tuple[str, str, str]] = []
    for s in survivors:
        mod, key = s.get("module"), s.get("key")
        if not isinstance(mod, str) or not isinstance(key, str):
            continue  # not a gate record — never counted as read
        fn = s.get("function") or function_of_mutant(s.get("mutant") or "")
        (named if fn else unnamed).append((mod, fn, key))
    lines_named = {(mod, key) for mod, _fn, key in named}
    seen = dict.fromkeys(named + [u for u in unnamed if (u[0], u[2]) not in lines_named])
    for mod, fn, key in seen:
        parsed = parse_key(key)
        if parsed is None:
            continue
        found = _locate(*parsed)
        if found is None:
            continue
        arg, call_owner = found
        n_call += 1
        hits = []
        sure, others = False, 0
        for path in tests_by_module[mod] if mod in tests_by_module else ():
            for f in fakes_cache[path]:
                if f["name"] != arg["callee"]:
                    continue
                same = owner_match(call_owner, f["owner"])
                if same is False:
                    others += 1
                    continue
                sure = sure or same is True
                hits.append(
                    {"test": path, "line": f["line"], "shape": f["shape"], "unused": f["unused"], "owner": f["owner"]}
                )
        if others and not hits:
            n_other += 1
        if hits:
            n_named += sure
            rows.append(
                {
                    "module": mod,
                    "function": fn,
                    "key": key,
                    "callee": arg["callee"],
                    "arg": f"{arg['kind']}:{arg['which']}",
                    "owner_named": sure,
                    "fakes": hits,
                }
            )
    return {
        "survivors": len(seen),
        "call_argument": n_call,
        "attributable": len(rows),
        "owner_named": n_named,
        "owner_other": n_other,
        "rows": rows,
        "ambiguous": ambiguous,
        "candidates": candidates,
    }
