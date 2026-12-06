# tepna-capture — tests/journal_nulls.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""One helper that supplies all six `loss_audit` journal readers as nulls.

`audit_night` and `write_night` bind each reader as a keyword default when the module loads, and each
reader binds `run=subprocess.run` the same way. A monkeypatch of `subprocess.run` cannot reach them, so
a test that names two or four readers still ran `journalctl` on the host for the rest. Its result then
depended on the host's journal. `install` replaces every reader default with a null, and a reader a test
passes by name still wins.
"""

import inspect

import loss_audit

READER_NAMES = ("journal", "clock_events", "job_spans", "journal_shape_of", "probe_armed", "stall_attr")


def _null(*_args, **_kwargs):
    return None


def _null_stall(_since, _until, night_dir, **_kwargs):
    """What `read_stall_attribution` returns when the journal is unreadable: never `None` as a whole.

    The callback half reads as unread and the sampler half still answers from the file beside the night."""
    return loss_audit.stall_attribution(None, night_dir)


def null_readers() -> dict:
    """Every reader name mapped to its real 'journal unreadable' answer: `None`, but a dict for `stall_attr`."""
    return {**{name: _null for name in READER_NAMES}, "stall_attr": _null_stall}


def targets(fn) -> list:
    """Every function object that carries the code of `fn`, so its keyword defaults are the ones a call uses.

    Outside mutmut that is `fn` alone. mutmut 3.9 wraps `fn` in a `(*args, **kwargs)` trampoline made with
    `functools.wraps`, whose `__kwdefaults__` is None. A call then runs the module copy `x_<name>__mutmut_orig`,
    or a mutant `x_<name>__mutmut_<n>`, each with its own defaults. `inspect.unwrap` reaches the original."""
    prefix = f"x_{fn.__name__}__mutmut_"
    copies = [getattr(loss_audit, n) for n in sorted(vars(loss_audit)) if n.startswith(prefix)]
    return [inspect.unwrap(fn), *(c for c in copies if callable(c))]


def install(monkeypatch) -> None:
    """Make every call of `audit_night` and `write_night` read no journal unless the call says so."""
    for fn in (loss_audit.audit_night, loss_audit.write_night):
        for target in targets(fn):
            defaults = dict(target.__kwdefaults__ or {})
            defaults.update({k: v for k, v in null_readers().items() if k in defaults})
            monkeypatch.setattr(target, "__kwdefaults__", defaults)
