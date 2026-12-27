# tepna-capture — tests for the END flag, the unparsed payload and the exit code of probe_polar_usb
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Read 58 (board #25177, ruled in #25187): R1, R4, R5, R6 and R7. Every reply here is made up from the
# framing constants; no test opens a device node.
import json

import probe_polar_usb as probe
import pytest

_FD = 41
_ENTRY_A = bytes.fromhex("0a060a02532f1000")  # entry{ name:"S/", size:0 }
_ENTRY_B = bytes.fromhex("0a0d0a0932303236303632312f1000")  # entry{ name:"20260621/", size:0 }


def _reply(body, end, initial=True):
    head = bytes([probe.IN_REPORT_ID, (len(body) << 2) | (1 if end else 0), 0x00])
    if initial:
        head += b"\x00\x00"
    return probe.to_report(head + body)


class _Dev:
    def __init__(self, replies, fail_read_at=None, fail_write_at=None, stale=0):
        self.replies = list(replies)
        self.fail_read_at, self.fail_write_at = fail_read_at, fail_write_at
        self.stale, self.reads, self.writes, self.closed = stale, 0, 0, False


def _install(monkeypatch, dev):
    monkeypatch.setattr(probe.os, "open", lambda path, flags: _FD)

    def _close(fd):
        assert fd == _FD
        dev.closed = True

    def _select(rl, wl, xl, timeout):
        assert rl == [_FD]
        if timeout == 0:
            return ([_FD], [], []) if dev.stale else ([], [], [])
        return ([_FD], [], []) if dev.replies else ([], [], [])

    def _read(fd, n):
        assert fd == _FD and n == probe.REPORT_BYTES
        dev.reads += 1
        if dev.fail_read_at == dev.reads:
            raise OSError(5, "Input/output error")
        if dev.stale:
            dev.stale -= 1
            return b"\x11\x04" + b"\x00" * 62
        return dev.replies.pop(0)

    def _write(fd, b):
        assert fd == _FD and len(b) == probe.REPORT_BYTES
        dev.writes += 1
        if dev.fail_write_at == dev.writes:
            raise OSError(5, "Input/output error")
        return len(b)

    monkeypatch.setattr(probe.os, "close", _close)
    monkeypatch.setattr(probe.select, "select", _select)
    monkeypatch.setattr(probe.os, "read", _read)
    monkeypatch.setattr(probe.os, "write", _write)


# ── R1 · a reply that does not end ───────────────────────────────────────────────────────────────────


def test_a_reply_cut_at_a_record_boundary_with_no_END_flag_is_not_complete(monkeypatch):
    """The first packet says MORE, the ACK draws nothing, and the body holds one whole entry. The parse
    is clean, so only the END flag can say that the listing is a subset."""
    dev = _Dev([_reply(_ENTRY_A, end=False)])
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/", window=0.05)
    assert r["entries"] == [("S/", 0)] and r["truncated"] is False
    assert r["ended"] is False
    assert r["complete"] is False


def test_a_reply_that_ends_is_marked_ended_and_complete(monkeypatch):
    dev = _Dev([_reply(_ENTRY_A, end=False), _reply(_ENTRY_B, end=True, initial=False)])
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["ended"] is True and r["complete"] is True
    assert r["entries"] == [("S/", 0), ("20260621/", 0)]


def test_the_packet_cap_stops_a_reply_without_marking_it_ended(monkeypatch):
    dev = _Dev([_reply(_ENTRY_A, end=False), _reply(_ENTRY_B, end=False, initial=False), _reply(b"", end=True)])
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/", max_packets=2)
    assert r["real"] == 2 and r["ended"] is False and r["complete"] is False


def test_the_verdict_of_a_reply_with_no_END_flag_leads_with_that():
    text, rc = probe.verdict_of({"ok": True, "ended": False, "truncated": False, "entries": [("S/", 0)]})
    assert text.startswith("⚠️ NOT ENDED — 1 complete entries")
    assert "reusable" not in text and "polar_mirror" in text
    assert rc == 0, "the device answered"


def test_no_END_flag_leads_over_truncation_because_it_names_the_cause():
    text, _ = probe.verdict_of({"ok": True, "ended": False, "truncated": True, "entries": []})
    assert text.startswith("⚠️ NOT ENDED — 0 complete entries") and "TRUNCATED" not in text


def test_an_ended_and_truncated_reply_keeps_the_truncation_verdict():
    text, rc = probe.verdict_of({"ok": True, "ended": True, "truncated": True, "entries": [("S/", 0)]})
    assert text.startswith("⚠️ TRUNCATED — 1 complete entries") and rc == 0


def test_an_ended_whole_listing_keeps_the_success_verdict():
    text, rc = probe.verdict_of({"ok": True, "ended": True, "truncated": False, "entries": [("S/", 0)]})
    assert "reusable" in text and rc == 0


# ── R4 · R5 · the payload that did not parse, and the one that parsed empty ──────────────────────────


def test_a_payload_the_parser_refuses_has_no_truncation_answer(monkeypatch):
    dev = _Dev([_reply(b"\x0b", end=True)])  # field 1, wire type 3: the parser raises
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["truncated"] is None, "no reader reached the end, so the cut was not measured"
    assert r["parsed"] is False and r["entries"] is None
    assert r["ok"] is False and r["complete"] is False and r["head"] == "0b"


def test_a_payload_that_parses_with_no_entry_is_an_empty_list_not_an_absent_one(monkeypatch):
    dev = _Dev([_reply(b"\x10\x05", end=True)])  # field 2 = 5: a legal message with no entry
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["parsed"] is True and r["entries"] == []
    assert r["truncated"] is False and r["ok"] is False and r["complete"] is False
    assert r["head"] == "1005", "the bytes stay, because an empty list cannot say what the device sent"


def test_the_two_no_entry_states_get_two_verdicts_and_both_exit_zero():
    refused, rc1 = probe.verdict_of({"ok": False, "ended": True, "parsed": False, "truncated": None})
    empty, rc2 = probe.verdict_of({"ok": False, "ended": True, "parsed": True, "truncated": False, "entries": []})
    assert "not a directory listing" in refused and "head" in refused
    assert "no directory entry" in empty and "empty directory" in empty
    assert refused != empty and (rc1, rc2) == (0, 0)


# ── R6 · the exit code ───────────────────────────────────────────────────────────────────────────────


def test_an_error_is_the_verdict_and_exits_two():
    assert probe.EXIT_NO_ANSWER == 2
    assert probe.verdict_of({"ok": False, "error": "window is closed", "ended": False}) == ("window is closed", 2)


def test_a_result_with_no_sign_of_a_reply_exits_two():
    assert probe.verdict_of({"ok": False}) == ("no answer", 2)


@pytest.mark.parametrize(
    ("replies", "expect_rc"),
    [([], 2), ([_reply(_ENTRY_A, end=True)], 0), ([_reply(b"\x0b", end=True)], 0)],
)
def test_main_returns_the_exit_code_of_the_verdict(monkeypatch, capsys, replies, expect_rc):
    dev = _Dev(replies)
    _install(monkeypatch, dev)
    assert probe.main(["--device", "/dev/hidraw0", "--window", "0.05"]) == expect_rc
    out = json.loads(capsys.readouterr().out)
    assert out["verdict"] == probe.verdict_of(out)[0]


# ── R7 · a failed read or write keeps what came before it ────────────────────────────────────────────


def test_a_failed_ACK_write_keeps_the_bytes_that_came_before_it(monkeypatch):
    dev = _Dev([_reply(_ENTRY_A, end=False)], fail_write_at=2)  # write 1 is the request, 2 is the ACK
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["ok"] is False and r["error"] == "write failed: Input/output error"
    assert r["real"] == 1 and r["idle"] == 0 and r["ended"] is False
    assert r["bytes"] == len(_ENTRY_A) and r["head"] == _ENTRY_A.hex()
    assert dev.closed is True


def test_a_failed_read_after_one_packet_keeps_that_packet(monkeypatch):
    dev = _Dev([_reply(_ENTRY_A, end=False), b""], fail_read_at=2)
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["error"] == "read failed: Input/output error"
    assert r["real"] == 1 and r["bytes"] == len(_ENTRY_A) and r["head"] == _ENTRY_A.hex()


def test_a_failed_request_write_is_an_error_with_no_bytes(monkeypatch):
    dev = _Dev([], fail_write_at=1)
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["error"] == "write failed: Input/output error"
    assert r["real"] == 0 and r["bytes"] == 0 and r["head"] is None, "no byte came, so no head"
    assert dev.closed is True


def test_a_failed_filler_ACK_and_a_failed_drain_read_are_errors_too(monkeypatch):
    dev = _Dev([b"\x11\x04" + b"\x00" * 62], fail_write_at=2)
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["error"].startswith("write failed") and r["idle"] == 1 and r["real"] == 0

    dev = _Dev([], fail_read_at=1, stale=1)
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["error"].startswith("read failed") and r["idle"] == 0 and r["head"] is None


def test_the_head_of_a_failed_reply_is_capped_at_48_bytes(monkeypatch):
    big = _ENTRY_B * 3 + _ENTRY_A  # 53 bytes in one first packet
    dev = _Dev([_reply(big, end=False)], fail_write_at=2)
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["bytes"] == 53 and r["head"] == big[:48].hex()


# ── the bytes before the body: what one short reply needs to prove the size rule ─────────────────────


def _raw(size, flags, num, length, body, initial):
    head = bytes([probe.IN_REPORT_ID, (size << 2) | flags, num]) + (length if initial else b"")
    return probe.to_report(head + body)


def test_the_result_keeps_the_header_of_the_first_and_the_last_real_reply(monkeypatch):
    """Row 2026-12-25-the-usb-probe-takes-the-size-field-as-the-body-length: the result kept the body only,
    so a run could not show the size byte and the length bytes of the reply that it read."""
    a = _raw(len(_ENTRY_A), 0, 7, b"\x2a\x01", _ENTRY_A, True)
    b = _raw(len(_ENTRY_A), 0, 8, b"", _ENTRY_A, False)
    c = _raw(len(_ENTRY_A), 1, 9, b"", _ENTRY_A, False)
    filler = bytes([probe.IN_REPORT_ID, 0x04, 0x00]) + bytes(61)
    _install(monkeypatch, _Dev([filler, a, b, c]))
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["ok"] is True and r["real"] == 3 and r["idle"] == 1
    assert r["first_header"] == a[:5].hex(), "report id, size and flags, packet number, two length bytes"
    assert r["first_header"].endswith("072a01")
    assert r["last_header"] == c[:3].hex(), "a later reply has no length bytes"


def test_one_report_gives_the_same_first_and_last_header(monkeypatch):
    a = _raw(len(_ENTRY_A), 1, 0, b"\x2a\x01", _ENTRY_A, True)
    _install(monkeypatch, _Dev([a]))
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["first_header"] == r["last_header"] == a[:5].hex()


def test_a_failed_write_keeps_the_header_and_no_real_reply_has_none(monkeypatch):
    a = _raw(len(_ENTRY_A), 0, 0, b"\x2a\x01", _ENTRY_A, True)
    _install(monkeypatch, _Dev([a], fail_write_at=2))
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert "error" in r and r["first_header"] == r["last_header"] == a[:5].hex()
    for dev in (_Dev([], fail_write_at=1), _Dev([])):  # a pipe error, then a quiet pipe
        _install(monkeypatch, dev)
        r = probe.fetch("/dev/hidraw0", "/U/0/")
        assert "error" in r and r["first_header"] is None and r["last_header"] is None


def test_a_device_node_with_no_permission_names_the_udev_rule(monkeypatch):
    def _refuse(path, flags):
        raise PermissionError(13, "made up")

    monkeypatch.setattr(probe.os, "open", _refuse)
    assert probe.fetch("/dev/none", "/") == {"ok": False, "error": "permission denied — install the udev rule"}
