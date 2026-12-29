# tepna-capture — tests/test_ringlogin.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The decision about the ring's login reply, without a link. The two times at which the daemon asks for
# it (in the 0.6 s window, and late) are driven in tests/test_capture_runners.py.

from __future__ import annotations

import hashlib
import logging

import pytest

import oxyii
import ringlogin


def _blob(type_byte: int = 0x01) -> bytes:
    salt = hashlib.md5(b"lepucloud").digest()
    plain = bytes([type_byte, 16, 0, 0]) + b"K" * 16
    return bytes(b ^ salt[i % 16] for i, b in enumerate(plain))


@pytest.mark.parametrize(
    ("payload", "want"),
    [(None, False), (b"", False), (bytes(16), False), (_blob(), True), (_blob(0x09), True)],
)
def test_only_a_key_reply_makes_the_frames_unreadable(payload, want):
    assert ringlogin.unreadable(payload) is want


def _settle(payload, caplog):
    said: list[tuple[str, dict]] = []
    log = logging.getLogger("t-ringlogin")
    with caplog.at_level(logging.INFO, logger="t-ringlogin"):
        out = ringlogin.settle("Ring", payload, lambda name, **kw: said.append((name, kw)), log)
    return out, said, [(r.levelname, r.getMessage()) for r in caplog.records]


def test_a_short_reply_is_published_and_the_session_goes_on(caplog):
    out, said, lines = _settle(bytes(16), caplog)
    why = oxyii.classify_auth_reply(bytes(16))[2]
    assert out is None
    assert said == [("Ring", {"auth_mode": "plaintext", "auth_reason": why})]
    assert lines == [("INFO", f"Ring: OP_AUTH answered — {why}")]


@pytest.mark.parametrize(("type_byte", "mode", "word"), [(0x01, "encrypted", "encrypted"), (0x09, "refuse", "refused")])
def test_a_key_reply_ends_the_session_and_says_why(caplog, type_byte, mode, word):
    out, said, lines = _settle(_blob(type_byte), caplog)
    why = oxyii.classify_auth_reply(_blob(type_byte))[2]
    assert out == word
    assert said == [
        ("Ring", {"auth_mode": mode, "auth_reason": why}),
        ("Ring", {"connected": False, "last_error": f"auth: {word} — {why}"}),
    ]
    assert lines == [
        (
            "ERROR",
            f"Ring: OP_AUTH says {mode} — {why}. Ending the session rather than reading ciphertext as vitals.",
        )
    ]
