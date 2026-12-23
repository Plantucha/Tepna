# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""Why a live BLE session ended, and whether that ending says the file is whole.

The live envelopes once read each ending as clean unless the daemon itself was stopping. A stream that
fell silent, or an exception in the session, then gave a file named COMPLETE. The session loops know
the reason, so they give it to `session_end` and the envelope carries it as `ended`.

`clean` has three values, and `acq_evidence_*` turns them into the completeness:

- True: the device or its wearer ended the recording. Nothing more was there to write.
- False: the host cut the recording, or a stream fell silent behind a live link. A part is absent.
  The host cuts it at a daemon stop, a cancelled runner (Forget, or a second Remember), the hold after
  a restart storm, an adapter recovery and a pull.
- None: the host cannot tell. A link that dropped looks the same for a strap that somebody switched
  off in the morning and for a strap out of range at 02:00. An exception has the same two readings,
  because a write to a device that left raises one."""

from __future__ import annotations

__all__ = ["CLEAN", "session_end"]

# The reasons in the order that `session_end` asks for them, each with its `clean` value.
CLEAN: dict[str, bool | None] = {
    "daemon-stop": False,
    "cancelled": False,
    "charging": True,
    "not-worn": True,
    "stalled": False,
    "storm-hold": False,
    "error": None,
    "adapter-recover": False,
    "paused": False,
    "link-lost": None,
}


def session_end(
    *,
    daemon_stop: bool,
    cancelled: bool = False,
    charging: bool = False,
    not_worn: bool = False,
    stalled: bool = False,
    storm_hold: bool = False,
    error: bool = False,
    adapter_recover: bool = False,
    paused: bool = False,
) -> tuple[str, bool | None]:
    """`(reason, clean)` for one ended session. PURE.

    More than one flag can be set, so the order decides. The daemon stop is first, because it raises
    errors of its own on the way out and it cancels each runner. A reason that the session loop chose
    comes before the global states that can start after it. With no flag set, only the link can have
    ended the session."""
    asked = {
        "daemon-stop": daemon_stop,
        "cancelled": cancelled,
        "charging": charging,
        "not-worn": not_worn,
        "stalled": stalled,
        "storm-hold": storm_hold,
        "error": error,
        "adapter-recover": adapter_recover,
        "paused": paused,
        "link-lost": True,
    }
    reason = next(name for name in CLEAN if asked[name])
    return reason, CLEAN[reason]
