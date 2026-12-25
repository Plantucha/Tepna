# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""TWO SWALLOWS THAT BROKE A STATED GUARANTEE, SILENTLY.

Most of this audit's sites cost a reason or a partial total. These two cost something the code
itself promises in a comment on the very line above:

  "the PSK does not outlive the association"   — and on a failed unlink, it does. The root helper
                                                 writes that file now: test_tepna_cpap_wifi_sh.py
  "back up before writing — a bad write bricks the daemon"  — and the write proceeds regardless

Both are correct to continue. Neither was correct to stay quiet: a surviving secret is a file
nothing else will ever look for, and a missing rollback copy is discovered only at the moment it
was needed.
"""


def test_THE_BACKUP_WARNING_SAYS_THE_WRITE_WENT_AHEAD():
    """Continuing is the right call — refusing a settings change because a backup failed strands the
    operator. The message has to say BOTH halves, or it reads as 'the change did not happen'."""
    import tests._srcscan as _s

    src = _s.module_source("webmon.py")
    i = src.index("could not back up")
    assert "WITHOUT a rollback copy" in src[i : i + 160]
