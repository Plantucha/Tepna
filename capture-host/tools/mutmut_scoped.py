#!/usr/bin/env python3
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""`mutmut`, generating mutants for the NAMED functions alone.

    python mutmut_scoped.py --scope x_alert_poller,xǁRingǁpoll -- run --max-children 4 'capture.x_…'

WHY. `mutmut run <glob>` applies the glob when it RUNS mutants and never when it GENERATES them, so a
five-line diff in one function of `capture.py` first wrote 20,021 mutants across 226 functions (562 MB)
to run 242 of them. The gate could not finish that, and `mutate-exclusions.json` declares the module
unmeasurable for that reason alone.

HOW, and why it is not a rewrite of the generated file. mutmut builds the list of mutations first and
then writes a trampoline for each function that HAS one; a function without a mutation it copies
verbatim. So this drops the out-of-scope mutations between those two steps and lets mutmut write the
file. Nothing here reads or edits generated code. Two properties follow:

- every function is present with its own body, so a kill is still a statement about the real module;
- mutmut numbers mutants per function, so an in-scope mutant keeps the number a whole run gives it.

IT REFUSES RATHER THAN RUN UNSCOPED. An empty scope and a mutmut whose internals moved both exit 2
before a mutant runs. `create_mutants` uses a process pool, and a pool that does not FORK imports mutmut
again without this filter, so a start method other than fork refuses too. The caller also reads the
generated file back (`mutation_diff.scope_violation`).
"""

from __future__ import annotations

import multiprocessing
import sys


def install(scope: frozenset[str]) -> str | None:
    """Put the filter into mutmut. Returns the reason it could not, or None."""
    import libcst as cst
    import mutmut.mutation.file_mutation as fm

    create = getattr(fm, "create_mutations", None)
    mangle = getattr(fm, "mangle_function_name", None)
    if create is None or mangle is None:
        return "this mutmut has no create_mutations/mangle_function_name — its generator moved"
    if multiprocessing.get_start_method() != "fork":
        return f"the process pool starts by {multiprocessing.get_start_method()!r}, which drops the filter"

    def in_scope(module) -> set[int]:
        keep: set[int] = set()
        for st in module.body:
            if isinstance(st, cst.FunctionDef) and mangle(name=st.name.value, class_name=None) in scope:
                keep.add(id(st))
            elif isinstance(st, cst.ClassDef) and isinstance(st.body, cst.IndentedBlock):
                for m in st.body.body:
                    if isinstance(m, cst.FunctionDef) and mangle(name=m.name.value, class_name=st.name.value) in scope:
                        keep.add(id(m))
        return keep

    def scoped(*args, **kwargs):
        module, mutations, *rest = create(*args, **kwargs)
        keep = in_scope(module)
        # NO REFUSAL HERE when nothing matches. This runs inside a pool worker, where a raise that is not
        # an `Exception` kills the worker and leaves the pool waiting for a result that never comes. A
        # scope with no match generates nothing, and the caller already judges a zero under its glob.
        return (module, [m for m in mutations if id(m.contained_by_top_level_function) in keep], *rest)

    fm.create_mutations = scoped
    return None


def main(argv: list[str]) -> int:
    if len(argv) < 4 or argv[0] != "--scope" or argv[2] != "--":
        print("usage: mutmut_scoped.py --scope <x_fn[,x_fn…]> -- <mutmut arguments>", file=sys.stderr)
        return 2
    scope = frozenset(s for s in argv[1].split(",") if s)
    why = install(scope) if scope else "the scope is empty"
    if why:
        print(f"mutmut-scoped: REFUSING — {why}", file=sys.stderr)
        return 2
    from mutmut.__main__ import cli

    cli(argv[3:], prog_name="mutmut")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
