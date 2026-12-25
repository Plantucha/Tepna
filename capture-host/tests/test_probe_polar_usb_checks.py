# tepna-capture — tests for four small checks of probe_polar_usb
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# RESIDUE row 2026-12-25-four-small-checks-are-absent-from-the-usb-probe (read 58, points 8 to 11).
# Every uevent and every reply here is made up; no test opens a device node.
import probe_polar_usb as probe
import pytest

_FD = 43
_FOREIGN_ID = 0x12


def _entry(name: bytes) -> bytes:
    inner = bytes([0x0A, len(name)]) + name + b"\x10\x00"
    return bytes([0x0A, len(inner)]) + inner


def _report(body, end, initial=True, report_id=probe.IN_REPORT_ID):
    head = bytes([report_id, (len(body) << 2) | (1 if end else 0), 0x00])
    if initial:
        head += b"\x00\x00"
    return probe.to_report(head + body)


class _Dev:
    def __init__(self, replies, fail_read_at=None):
        self.replies, self.fail_read_at = list(replies), fail_read_at
        self.reads, self.writes, self.opened = 0, [], 0


def _install(monkeypatch, dev):
    def _open(path, flags):
        dev.opened += 1
        return _FD

    def _read(fd, n):
        dev.reads += 1
        if dev.fail_read_at == dev.reads:
            raise OSError(5, "Input/output error")
        return dev.replies.pop(0)

    def _select(rl, wl, xl, timeout):
        return ([_FD], [], []) if timeout and dev.replies else ([], [], [])

    monkeypatch.setattr(probe.os, "open", _open)
    monkeypatch.setattr(probe.os, "close", lambda fd: None)
    monkeypatch.setattr(probe.os, "read", _read)
    monkeypatch.setattr(probe.os, "write", lambda fd, b: dev.writes.append(b) or len(b))
    monkeypatch.setattr(probe.select, "select", _select)


def _tree(tmp_path, monkeypatch, nodes):
    for name, uevent in nodes.items():
        d = tmp_path / name / "device"
        d.mkdir(parents=True)
        (d / "uevent").write_text(uevent, encoding="utf-8")
    monkeypatch.setattr(probe.glob, "glob", lambda pat: sorted(str(p) for p in tmp_path.iterdir()))


# ── 1 · the report id ────────────────────────────────────────────────────────────────────────────────


def test_a_report_with_another_id_is_no_part_of_the_reply(monkeypatch):
    """The foreign report carries a whole entry and an END flag. Counted as a reply it would end the
    fetch with a list the device never sent on this pipe."""
    dev = _Dev([_report(_entry(b"X/"), end=True, report_id=_FOREIGN_ID), _report(_entry(b"S/"), end=True)])
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["entries"] == [("S/", 0)] and r["real"] == 1 and r["idle"] == 0
    assert r["foreign"] == 1
    assert len(dev.writes) == 1, "the request only: a foreign report draws no ACK"


def test_foreign_reports_count_against_the_packet_cap(monkeypatch):
    dev = _Dev([_report(b"", end=False, report_id=_FOREIGN_ID)] * 50)
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/", window=30.0, max_packets=5)
    assert r["foreign"] == 5 and r["real"] == 0 and r["idle"] == 0
    assert r["ok"] is False
    assert r["error"].startswith("only reports with another report id came (5)")
    assert "filler" not in r["error"] and "replug" not in r["error"], "no filler came, so no closed window"


def test_silence_is_named_as_silence_and_not_as_a_closed_window(monkeypatch):
    dev = _Dev([])
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/", window=0.05)
    assert (r["real"], r["idle"], r["foreign"]) == (0, 0, 0)
    assert r["error"].startswith("no report came in the wait")
    assert "filler" not in r["error"] and "replug" not in r["error"] and "another report id" not in r["error"]


def test_filler_names_the_closed_window_also_when_a_foreign_report_came(monkeypatch):
    filler = bytes([probe.IN_REPORT_ID, 0x04]) + b"\x00" * 62
    for replies, n_foreign in (([filler], 0), ([_report(b"", end=False, report_id=_FOREIGN_ID), filler], 1)):
        dev = _Dev(replies)
        _install(monkeypatch, dev)
        r = probe.fetch("/dev/hidraw0", "/U/0/", window=0.05)
        assert (r["idle"], r["foreign"]) == (1, n_foreign)
        assert r["error"].startswith("device answered only 1-byte filler") and "replug" in r["error"]


def test_a_failed_read_after_a_foreign_report_keeps_the_foreign_count(monkeypatch):
    dev = _Dev([_report(b"", end=False, report_id=_FOREIGN_ID), b""], fail_read_at=2)
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["error"].startswith("read failed") and r["foreign"] == 1


# ── 2 · the device ids ───────────────────────────────────────────────────────────────────────────────


def test_the_ids_of_a_uevent_are_read_as_numbers():
    assert probe._hid_ids("0003:00000DA4:00000008") == (0x0DA4, 0x0008)
    assert probe._hid_ids("0003:00000da4:00000080") == (0x0DA4, 0x0080)


@pytest.mark.parametrize(
    "bad", ["", "00000DA4:00000008", "0003:00000DA4:00000008:0", "0003:zzzz:00000008", "0003:0DA4:xy"]
)
def test_an_id_value_of_another_shape_gives_no_ids(bad):
    assert probe._hid_ids(bad) is None


def test_product_0080_is_not_product_0008(tmp_path, monkeypatch):
    _tree(tmp_path, monkeypatch, {"hidraw0": "HID_ID=0003:00000DA4:00000080\nHID_UNIQ=AA\n"})
    assert probe.find_device() is None


def test_the_two_ids_in_the_wrong_fields_do_not_match(tmp_path, monkeypatch):
    _tree(tmp_path, monkeypatch, {"hidraw0": "HID_ID=0003:00000008:00000DA4\nHID_UNIQ=AA\n"})
    assert probe.find_device() is None


def test_a_node_with_no_id_line_is_passed_over_and_the_next_one_is_found(tmp_path, monkeypatch):
    _tree(
        tmp_path,
        monkeypatch,
        {"hidraw0": "HID_NAME=no id\n", "hidraw1": "HID_ID=0003:00000DA4:00000008\nHID_UNIQ=0C301E3F\n"},
    )
    assert probe.find_device() == ("/dev/hidraw1", "0C301E3F")


def test_the_ids_asked_for_are_the_ids_compared(tmp_path, monkeypatch):
    _tree(tmp_path, monkeypatch, {"hidraw0": "HID_ID=0003:00001050:00000407\nHID_UNIQ=K\n"})
    assert probe.find_device() is None
    assert probe.find_device("1050", "0407") == ("/dev/hidraw0", "K")
    assert probe.find_device("1050", "0408") is None and probe.find_device("1051", "0407") is None


def test_an_absent_serial_is_None_and_an_empty_one_is_empty(tmp_path, monkeypatch):
    _tree(
        tmp_path,
        monkeypatch,
        {"hidraw0": "HID_ID=0003:00000DA4:00000008\n"},
    )
    assert probe.find_device() == ("/dev/hidraw0", None)
    (tmp_path / "hidraw0" / "device" / "uevent").write_text(
        "HID_ID=0003:00000DA4:00000008\nHID_UNIQ=\n", encoding="utf-8"
    )
    assert probe.find_device() == ("/dev/hidraw0", "")


# ── 3 · the path limit ───────────────────────────────────────────────────────────────────────────────


def test_a_path_of_55_bytes_is_the_longest_request():
    assert probe.MAX_PATH_BYTES == 55
    r = probe.build_request("/" + "a" * 54)
    assert len(r) == probe.REPORT_BYTES and r[1] == 63 << 2 and r[3] == 59
    assert r[-1] == ord("a"), "the path ends on the last byte of the report"


def test_a_path_of_56_bytes_is_refused():
    with pytest.raises(ValueError, match="path is 56 bytes; one request holds at most 55"):
        probe.build_request("/" + "a" * 55)


def test_the_limit_counts_bytes_not_characters():
    assert len("é" * 28) == 28
    with pytest.raises(ValueError, match="path is 56 bytes"):
        probe.build_request("é" * 28)


def test_fetch_refuses_a_long_path_before_it_opens_the_node(monkeypatch, capsys):
    dev = _Dev([])
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/" + "a" * 55)
    assert r == {"ok": False, "error": "path is 56 bytes; one request holds at most 55"}
    assert dev.opened == 0 and dev.writes == []
    assert probe.main(["--device", "/dev/hidraw0", "--path", "/" + "a" * 55]) == probe.EXIT_NO_ANSWER
    assert "path is 56 bytes" in capsys.readouterr().out


# ── 4 · the cut list ─────────────────────────────────────────────────────────────────────────────────


def _packets(entries):
    body = b"".join(entries)
    parts = [body[:56]] + [body[i : i + 56] for i in range(56, len(body), 56)]
    last = len(parts) - 1
    return [_report(p, end=(i == last), initial=(i == 0)) for i, p in enumerate(parts)]


def test_a_list_of_41_entries_shows_40_and_counts_41(monkeypatch):
    names = [f"{i:02d}".encode() for i in range(41)]
    dev = _Dev(_packets([_entry(n) for n in names]))
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["ended"] is True and r["truncated"] is False
    assert r["entry_count"] == 41 and len(r["entries"]) == probe.ENTRY_CAP == 40
    assert r["entries"][-1] == ("39", 0)


def test_a_list_of_40_entries_is_shown_whole(monkeypatch):
    dev = _Dev(_packets([_entry(f"{i:02d}".encode()) for i in range(40)]))
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["entry_count"] == 40 and len(r["entries"]) == 40


def test_a_payload_that_did_not_parse_has_no_entry_count(monkeypatch):
    dev = _Dev([_report(b"\x0b", end=True)])
    _install(monkeypatch, dev)
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["entry_count"] is None and r["entries"] is None


def test_the_verdict_counts_all_entries_not_the_shown_ones():
    shown = [("x", 0)] * 40
    text, _ = probe.verdict_of({"ok": True, "ended": True, "truncated": True, "entry_count": 41, "entries": shown})
    assert text.startswith("⚠️ TRUNCATED — 41 complete entries")
    text, _ = probe.verdict_of({"ok": True, "ended": False, "entry_count": 41, "entries": shown})
    assert text.startswith("⚠️ NOT ENDED — 41 complete entries")
