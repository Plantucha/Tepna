# tepna-capture — ringlogin.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# What the daemon does with the login reply of the ring (OP_AUTH, 0xFF).
#
# `oxyii.classify_auth_reply` says what a reply means. This module says what follows from it, and it is
# the one place for that, because the reply can arrive at two times: inside the 0.6 s after the request,
# or later, when the poll loop already runs. Until 2026-12-29 only the first time was read. A reply after
# it went into a list that nobody looked at again, and the session went on as "undetermined".
"""The one decision about the ring's login reply, for a reply in time and for a late one."""

from __future__ import annotations

import logging
from collections.abc import Callable

import oxyii


def unreadable(payload: bytes | None) -> bool:
    """True when this reply says that the frames after it are not plaintext.

    The data callback asks it for each frame. The connect path ends the session, but it runs on its own
    schedule, so frames can arrive between the reply and the end. `decode()` passes ciphertext (its CRC
    covers the envelope), and those frames would go into the night as SpO2 and pulse."""
    return oxyii.classify_auth_reply(payload)[0] != oxyii.AUTH_PLAINTEXT


def settle(name: str, payload: bytes | None, publish: Callable[..., None], log: logging.Logger) -> str | None:
    """Publish what the reply says. Returns None to go on, or the word for why the session must end.

    ⚠️ CALL IT ONLY FOR A REPLY THAT ARRIVED. The classifier maps "no reply" to plaintext, which is a
    positive claim, and a silent ring supports no claim.

    ENCRYPTED and REFUSE both end the session, for one reason: this build has no decryptor on the live
    path, so to go on means to read ciphertext as SpO2 and pulse. A key that we cannot use is no better
    than one that we cannot parse."""
    mode, _key, why = oxyii.classify_auth_reply(payload)
    publish(name, auth_mode=mode, auth_reason=why)
    if mode == oxyii.AUTH_PLAINTEXT:
        log.info("%s: OP_AUTH answered — %s", name, why)
        return None
    stop = "encrypted" if mode == oxyii.AUTH_ENCRYPTED else "refused"
    log.error("%s: OP_AUTH says %s — %s. Ending the session rather than reading ciphertext as vitals.", name, mode, why)
    publish(name, connected=False, last_error=f"auth: {stop} — {why}")
    return stop
