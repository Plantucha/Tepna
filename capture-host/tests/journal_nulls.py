# tepna-capture — tests/journal_nulls.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""One helper that supplies all six `loss_audit` journal readers as nulls.

`audit_night` and `write_night` bind each reader as a keyword default when the module loads, and each
reader binds `run=subprocess.run` the same way. A monkeypatch of `subprocess.run` cannot reach them, so
a test that names two or four readers still ran `journalctl` on the host for the rest. Its result then
depended on the host's journal. `install` replaces every reader default with a null, and a reader a test
passes by name still wins.
"""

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


def install(monkeypatch) -> None:
    """Make every call of `audit_night` and `write_night` read no journal unless the call says so."""
    for fn in (loss_audit.audit_night, loss_audit.write_night):
        defaults = dict(fn.__kwdefaults__ or {})
        defaults.update({k: v for k, v in null_readers().items() if k in defaults})
        monkeypatch.setattr(fn, "__kwdefaults__", defaults)
