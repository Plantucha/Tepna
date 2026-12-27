# tepna-capture — tests/test_archive_and_link_edges.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The edges that the join of 2026-12-24 left unread: an exact limit, a second row, a key of a result, the
encoding of a file. Each test names the line it holds. All data here is made up."""

import asyncio
import builtins
import datetime as _dt
import json
import logging
import os
import pathlib
import types

import ble_sniff
import clockcfg
import cpap_live
import cpap_shadow_runner
import cpap_spool_caller
import cpap_stream_watch as csw
import host_clock
import link_distress
import night_report
import nightarchive
import polar_mirror
import pytest
import storage_targets
import wifi_join
import wifi_uplink


def _run(coro):
    return asyncio.run(coro)


def _opened(monkeypatch):
    """Every `open` call from here on, as `(path, encoding, errors)`. The files are really opened."""
    calls, real = [], builtins.open

    def spy(file, *a, **kw):
        calls.append((str(file), kw.get("encoding"), kw.get("errors")))
        return real(file, *a, **kw)

    monkeypatch.setattr(builtins, "open", spy)
    return calls


# ── ble_sniff ────────────────────────────────────────────────────────────────────────────────────


def test_an_eleven_byte_record_is_long_enough_to_carry_a_bad_crc_flag():
    pkt = bytes([0, 4, 0, 2, 0, 0, 6, 0, 0, 0, 0])  # length field 4 = 11 - 7, protocol 2, flags 0 = CRC bad
    assert len(pkt) == 11
    assert ble_sniff.crc_ok(pkt) is False
    assert ble_sniff.crc_ok(bytes([0, 3, 0, 2, 0, 0, 6, 0, 0, 0])) is None  # one byte less is no record


# ── clockcfg ─────────────────────────────────────────────────────────────────────────────────────


def test_set_tz_gives_the_zone_and_the_privilege_to_the_helper(monkeypatch):
    calls = []

    async def helper(*args, **kw):
        calls.append((args, kw))
        return {"ok": True, "detail": ""}

    monkeypatch.setattr(clockcfg, "_helper", helper)
    assert _run(clockcfg.set_tz("Europe/Prague")) == {"ok": True, "detail": "", "timezone": "Europe/Prague"}
    _run(clockcfg.set_tz("Europe/Prague", sudo=False))
    assert calls == [(("tz", "Europe/Prague"), {"sudo": True}), (("tz", "Europe/Prague"), {"sudo": False})]


# ── the CPAP journal ─────────────────────────────────────────────────────────────────────────────


def _row(ms, state="Therapy", reachable="True", cls=""):
    """One row of SESSIONDETECT.csv: the nine fields that the readers use, and no more."""
    return f"{ms};;;;;{cls};;{reachable};{state}"


def test_a_row_of_a_failed_poll_is_no_state_even_when_it_carries_one():
    assert cpap_live.journal_rows("\n".join([_row(1000, reachable="False"), _row(2000)])) == [(2000.0, "Therapy")]


def test_the_therapy_sum_reads_past_a_short_row_and_past_a_row_after_the_window():
    text = "\n".join(["torn;row", _row(0), _row(90_000, "Standby"), _row(30_000), _row(60_000)])
    assert csw.therapy_minutes(text, until_ms=90_000) == 1.0


def test_the_window_of_the_therapy_sum_holds_its_start_and_not_its_end():
    text = "\n".join(_row(t) for t in (0, 30_000, 60_000, 90_000))
    assert csw.therapy_minutes(text, since_ms=30_000, until_ms=90_000) == 0.5
    assert csw.therapy_minutes(text, since_ms=30_000) == 1.0


def test_failed_polls_count_against_the_coverage_whatever_state_they_carry(monkeypatch):
    monkeypatch.setattr(csw, "MIN_OBSERVED_FRAC", 0.5)
    seen = [_row(0), _row(30_000)]
    lost = [_row(t, reachable=r) for t, r in ((1000, "False"), (2000, "0"), (3000, "FALSE"))]
    assert csw.therapy_minutes("\n".join(seen + lost[:2])) == 0.5  # the exact share still answers
    assert csw.therapy_minutes("\n".join(seen + lost)) is None


def test_a_short_interval_and_the_longest_interval_count_whole_and_a_longer_one_counts_one_poll():
    def minutes(gap_s):
        return csw.therapy_minutes("\n".join([_row(0), _row(gap_s * 1000, "Standby")]))

    assert minutes(0) == 0.0
    assert minutes(0.6) == pytest.approx(0.01)
    assert minutes(120) == 2.0
    assert minutes(121) == 0.5


def test_the_reason_of_the_failed_polls_reads_every_row():
    text = "\n".join(["torn;row", _row(0), *[_row(t, "", "False", "A") for t in (1, 2, 3)], _row(4, "", "0", "B")])
    assert csw.unreachable_reason(text) == {
        "n": 4,
        "classes": {"A": 3, "B": 1},
        "dominant": "A",
        "unanimous_absent": False,
    }


def test_a_tie_between_two_reasons_takes_the_later_name():
    text = "\n".join(_row(t, "", "False", cls) for t, cls in enumerate("ABBA"))
    assert csw.unreachable_reason(text)["dominant"] == "B"


def test_an_unreadable_header_makes_a_zero_unknown_and_never_hides_a_later_file():
    assert csw.stream_minutes([("x", "y")]) is None
    assert csw.stream_minutes([("x", "y"), (2, 60)]) == 2.0
    assert csw.stream_minutes([(0, 60)]) == 0.0


# ── the CPAP session detector ────────────────────────────────────────────────────────────────────


class _Supervisor:
    def __init__(self):
        self.seen = []

    def observe(self, obs):
        self.seen.append(obs)


def test_a_cycle_that_saw_nothing_carries_the_host_time_in_ms():
    sup = _Supervisor()
    cpap_shadow_runner._hold(sup, lambda: 1234.5)
    assert [(o.host_ms, o.reachable) for o in sup.seen] == [(1_234_500, False)]


def test_the_detector_logs_each_change_of_the_key_one_time(caplog):
    creds = {"masterPairKey": "00"}
    steps = [lambda: None, creds.clear, lambda: None, lambda: creds.update(masterPairKey="00"), lambda: None]
    left = iter(steps)

    async def sleep(_s):
        next(left)()

    cycles = iter([False] * len(steps))
    with caplog.at_level(logging.INFO, logger=cpap_shadow_runner.log.name):
        _run(
            cpap_shadow_runner.run_shadow_loop(
                connect=None,
                creds=creds,
                supervisor=_Supervisor(),
                is_capturing=lambda: True,
                session_writer=None,
                clock_writer=None,
                host_epoch=lambda: 0.0,
                sleep=sleep,
                poll_interval_s=1.0,
                should_stop=lambda: next(cycles, True),
            )
        )
    said = ["no pairing key" if "no pairing key" in r.getMessage() else "present" for r in caplog.records]
    assert said == ["no pairing key", "present"]


def test_a_malformed_connection_has_no_disconnect_to_fail(caplog):
    async def connect():
        return ("write", "recv")

    with caplog.at_level(logging.WARNING), pytest.raises(ValueError):
        _run(
            cpap_spool_caller.spool_pull_cycle(
                connect=connect,
                creds={"masterPairKey": "00", "clientId": "c"},
                root="/nowhere",
                epoch_start="x",
                establish=None,
                cipher_factory=None,
                pull_round=None,
                sync=None,
            )
        )
    assert not [r for r in caplog.records if "disconnect failed" in r.getMessage()]


# ── host_clock ───────────────────────────────────────────────────────────────────────────────────


def test_a_systemd_time_keeps_one_decimal_of_a_microsecond():
    assert host_clock._span_us("0.12362ms") == 123.6


# ── link_distress ────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(("observed", "held"), [(-1.0, 10.0), (1.0, -10.0), (float("nan"), 1.0), (1.0, float("inf"))])
def test_one_unusable_input_is_enough_for_unknown(observed, held):
    got = link_distress.assess(observed, [1, 1, 1], held)
    assert (got["state"], got["observed"], got["sustained_s"]) == (link_distress.UNKNOWN, None, None)


def test_the_band_uses_the_floor_and_the_factor_of_the_caller():
    assert link_distress.assess(1.0, [1, 1, 1], 0, floor_per_h=20.0, mult=3.0)["band"] == 20.0
    assert link_distress.assess(1.0, [1, 1, 1], 0, floor_per_h=2.0, mult=3.0)["band"] == 3.0


def test_the_published_numbers_are_rounded_each_to_its_own_place():
    got = link_distress.assess(12.34567, [1.23456] * 3, 45.678)
    assert (got["observed"], got["band"], got["median"], got["sustained_s"]) == (12.35, 12.35, 1.235, 45.7)
    assert link_distress.assess(1.0, [1.23456] * 3, 0, mult=20.0)["band"] == 24.69


def test_a_rate_on_the_band_is_inside_it():
    assert link_distress.assess(10.0, [1, 1, 1], 9999)["state"] == link_distress.OK
    assert link_distress.assess(10.1, [1, 1, 1], 9999)["state"] == link_distress.DISTRESSED


def test_the_growth_of_a_counter_reads_any_series_one_time():
    assert link_distress.counter_growth(iter([1, 3, 0, 2, 2])) == 4


# ── night_report ─────────────────────────────────────────────────────────────────────────────────


def test_a_clock_line_needs_a_summary_that_is_a_record():
    assert night_report.clock_lines(["arrival"]) == []


def test_a_row_with_no_stability_does_not_end_the_clock_lines():
    good = {"device": "Polar H10", "meas": "ECG", "stability": {"ok": True, "classification": {"meaning": "m" * 50}}}
    lines = night_report.clock_lines({"arrival": ["torn", {"stability": {"ok": False}}, good]})
    assert len(lines) == 1
    assert lines[0].startswith(f"clock H10/ECG: refused({'m' * 40}) ")


# ── nightarchive ─────────────────────────────────────────────────────────────────────────────────

NIGHT = "2026-07-18"
MARK = nightarchive._MARKER


@pytest.fixture
def box(tmp_path, monkeypatch):
    """Captures and a mirror, and a working folder of its own, so a path with no folder part shows."""
    cwd = tmp_path / "cwd"
    cwd.mkdir()
    monkeypatch.chdir(cwd)
    monkeypatch.setattr(nightarchive, "_MTIME_LOST", set())
    return types.SimpleNamespace(cap=str(tmp_path / "captures"), dest=str(tmp_path / "mirror"), cwd=cwd)


def _file(*parts, text="rows", mtime=1000.0):
    path = os.path.join(*parts)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    pathlib.Path(path).write_text(text, encoding="utf-8")
    os.utime(path, (mtime, mtime))
    return path


def test_a_copy_two_seconds_off_still_keeps_its_mtime(box, monkeypatch):
    sp, real = _file(box.cap, "stored", "a.dat"), os.utime
    for off, lost in ((2, set()), (3, {box.dest})):

        def shifted(path, ns, off=off):
            real(path, ns=(ns[0], ns[1] + off * 10**9))

        monkeypatch.setattr(os, "utime", shifted)
        nightarchive._copy_whole(sp, _file_name(box.dest), os.stat(sp), box.dest, nightarchive.shutil.copy)
        assert nightarchive._MTIME_LOST == lost


def _file_name(dest):
    os.makedirs(dest, exist_ok=True)
    return os.path.join(dest, "a.dat")


def test_the_confirmer_is_strict_unless_the_caller_says_that_the_mirror_drops_the_mtime(box):
    _file(box.cap, NIGHT, "a.txt")
    _file(box.dest, NIGHT, "a.txt", mtime=5000.0)
    pair = (os.path.join(box.cap, NIGHT), os.path.join(box.dest, NIGHT), MARK)
    assert nightarchive._mirror_matches(*pair) is False
    assert nightarchive._mirror_matches(*pair, True) is True


def test_the_confirmer_leaves_out_the_marker_that_it_was_given(box):
    _file(box.cap, NIGHT, "a.txt")
    _file(box.cap, NIGHT, ".other")
    _file(box.dest, NIGHT, "a.txt")
    pair = (os.path.join(box.cap, NIGHT), os.path.join(box.dest, NIGHT))
    assert nightarchive._mirror_matches(*pair, ".other") is True
    assert nightarchive._mirror_matches(*pair, MARK) is False


def test_a_marker_is_utf8_when_written_and_when_read(box, monkeypatch):
    night = os.path.dirname(_file(box.cap, NIGHT, "a.txt"))
    calls = _opened(monkeypatch)
    nightarchive.write_marker(night, "mount:/záloha", {})
    assert nightarchive._names_other_target(night, "mount:/záloha", MARK) is False
    path = os.path.join(night, MARK)
    assert calls == [(path, "utf-8", None), (path, "utf-8", "replace")]


def test_a_marker_with_bytes_that_are_no_text_names_another_target(box):
    path = _file(box.cap, NIGHT, MARK)
    pathlib.Path(path).write_bytes(b"\xff\xfe")
    assert nightarchive._names_other_target(os.path.dirname(path), "mount:/x", MARK) is True


def test_an_old_marker_after_a_named_one_takes_the_target_through_a_file_beside_the_nights(box, monkeypatch):
    named = _file(box.cap, "2026-07-17", MARK, text="mount:/old")
    empty = _file(box.cap, NIGHT, MARK, text="")
    calls = _opened(monkeypatch)
    nightarchive.adopt_old_markers(box.cap, "mount:/new")
    monkeypatch.undo()
    assert calls == [(os.path.join(box.cap, f"{MARK}.{NIGHT}.tepna-part"), "utf-8", None)]
    assert pathlib.Path(named).read_text(encoding="utf-8") == "mount:/old"
    assert pathlib.Path(empty).read_text(encoding="utf-8") == "mount:/new"


def test_the_tree_copy_leaves_the_marker_name_out(box):
    _file(box.cap, "stored", "a.dat")
    _file(box.cap, "stored", MARK, text="")
    assert nightarchive.mirror_subtree(box.cap, "stored", box.dest) == 1
    assert os.listdir(os.path.join(box.dest, "stored")) == ["a.dat"]


def test_the_tree_copy_takes_a_newer_copy_only_where_the_mirror_drops_the_mtime(box):
    _file(box.cap, "stored", "a.dat")
    _file(box.dest, "stored", "a.dat", mtime=5000.0)
    nightarchive._MTIME_LOST.add(box.dest)
    assert nightarchive.mirror_subtree(box.cap, "stored", box.dest) == 0
    nightarchive._MTIME_LOST.clear()
    assert nightarchive.mirror_subtree(box.cap, "stored", box.dest) == 1


def test_the_tree_copy_names_the_mirror_that_dropped_the_mtime(box, monkeypatch):
    _file(box.cap, "stored", "a.dat")

    def refuse(*_a, **_k):
        raise PermissionError("no utime on this mount")

    monkeypatch.setattr(os, "utime", refuse)
    nightarchive.mirror_subtree(box.cap, "stored", box.dest)
    assert nightarchive._MTIME_LOST == {box.dest}


def test_a_marker_in_the_working_folder_marks_no_night_and_a_night_with_no_marker_is_pending(box):
    _file(str(box.cwd), MARK, text="")
    _file(box.cap, "2026-07-17", "a.txt")
    _file(box.cap, NIGHT, "a.txt")
    _file(box.cap, NIGHT, MARK, text="", mtime=2000.0)
    assert nightarchive.pending_nights(box.cap, set()) == ["2026-07-17"]
    os.unlink(box.cwd / MARK)
    assert nightarchive.pending_nights(box.cap, set()) == ["2026-07-17"]


def test_an_archived_night_is_not_offered_again_when_the_mirror_drops_the_mtime(box, monkeypatch):
    monkeypatch.setattr(nightarchive, "_may_refill", lambda *_a: True)
    _file(box.cap, NIGHT, "a.txt")
    _file(box.cap, NIGHT, MARK, text="", mtime=2000.0)
    _file(box.dest, NIGHT, "a.txt", mtime=5000.0)
    assert nightarchive.pending_nights(box.cap, set(), dest=box.dest) == [NIGHT]
    nightarchive._MTIME_LOST.add(box.dest)
    assert nightarchive.pending_nights(box.cap, set(), dest=box.dest) == []


def test_a_target_with_no_host_has_an_empty_place_for_it():
    assert storage_targets.target_name({"protocol": "smb", "share": "/s/"}) == "smb:///s"


# ── polar_mirror ─────────────────────────────────────────────────────────────────────────────────


class _Fs:
    """A device with one folder. `blobs` maps a path to its bytes, or to the error of its read."""

    def __init__(self, blobs):
        self.blobs, self.timeouts = blobs, []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_a):
        return False

    async def list_dir_ex(self, _path):
        return [(p[1:], 3) for p in self.blobs], False

    async def get(self, path, **kw):
        self.timeouts.append(kw.get("timeout"))
        if isinstance(self.blobs[path], Exception):
            raise self.blobs[path]
        return self.blobs[path]


def test_each_file_of_the_mirror_has_its_size_and_its_state(box, monkeypatch):
    os.makedirs(box.dest)
    _file(box.dest, "HERE.BIN", text="abc")
    fs = _Fs({"/HERE.BIN": b"new", "/XX.BIN": b"abc", "/LATE.BIN": TimeoutError(), "/BAD.BIN": RuntimeError("106")})
    fs.blobs["/X.."] = b"abc"  # a file name with two dots in it stays in the folder
    names = [*(p[1:] for p in fs.blobs), "../OUT.BIN"]
    out = {"dirs": {"/": [{"name": n, "size": 3} for n in names]}, "files": {}, "when": pathlib.PurePosixPath("/w")}
    _run(polar_mirror.fetch_all(fs, out, box.dest, False))
    assert out["files"] == {
        "/HERE.BIN": {"bytes": 3, "status": "already local"},
        "/XX.BIN": {"bytes": 3, "declared": 3, "sha256_12": "ba7816bf8f01", "status": "pulled"},
        "/LATE.BIN": {"declared": 3, "status": "TIMEOUT — device never answered"},
        "/BAD.BIN": {"declared": 3, "status": "RuntimeError: 106"},
        "/X..": {"bytes": 3, "declared": 3, "sha256_12": "ba7816bf8f01", "status": "pulled"},
        "/../OUT.BIN": {"declared": 3, "status": "REFUSED — the path goes outside the mirror folder"},
    }
    assert fs.timeouts == [polar_mirror.FILE_TIMEOUT] * 4
    assert sorted(os.listdir(box.dest)) == ["HERE.BIN", "MANIFEST.json", "X..", "XX.BIN"]
    # the manifest of a run that stops here: written after the last read, in the folder of the mirror
    text = pathlib.Path(box.dest, "MANIFEST.json").read_text(encoding="utf-8")
    assert json.loads(text)["when"] == "/w"
    assert text.startswith('{\n "dirs"')


def test_a_redacted_file_keeps_its_size_and_its_placeholder_is_utf8(box, monkeypatch):
    path = "/U/0/USERID.BPB"
    out = {"dirs": {"/U/0/": [{"name": "USERID.BPB", "size": 5}]}, "files": {}}
    calls = _opened(monkeypatch)
    _run(polar_mirror.fetch_all(None, out, box.dest, True))
    assert out["files"] == {path: {"bytes": 5, "status": "REDACTED (personal data / bonding keys)"}}
    assert calls == [(os.path.join(box.dest, path[1:]), "utf-8", None)]


def test_the_mirror_asks_the_device_it_was_given_and_its_manifest_says_when_it_ended(box, monkeypatch):
    asked = []

    def trust(address):
        asked.append(("trust", address))
        return pathlib.PurePosixPath("trusted")

    def link(address):
        asked.append(("link", address))
        return _Fs({})

    monkeypatch.setattr(polar_mirror, "ensure_trusted", trust)
    monkeypatch.setattr(polar_mirror.psftp, "PolarPsFtp", link)
    out = _run(polar_mirror.mirror("dev-1", box.dest, False))
    assert asked == [("trust", "dev-1"), ("link", "dev-1")]
    assert _dt.datetime.fromisoformat(out["finished"]) >= _dt.datetime.fromisoformat(out["started"])
    text = pathlib.Path(box.dest, "MANIFEST.json").read_text(encoding="utf-8")
    assert json.loads(text) == {**out, "trust": "trusted"}
    assert text.startswith('{\n "address"')


def test_every_personal_file_in_full_is_named_one_on_a_line(box, monkeypatch, capsys):
    for rel, text in (
        ("U/0/A.BIN", "x"),
        ("U/0/USERID.BPB", "name"),
        ("SYS/BT/0/A.BPB", "key"),
        ("SYS/BT/0/B.BPB", "key"),
    ):
        _file(box.dest, *rel.split("/"), text=text)
    _file(box.dest, "SYS", "BT", "0", "0.BPB", text=polar_mirror.PLACEHOLDER)
    full = ["/SYS/BT/0/A.BPB", "/SYS/BT/0/B.BPB", "/U/0/USERID.BPB"]
    # one fixed order for the names of a folder: the plain file and the blank one come first
    walk = os.walk
    monkeypatch.setattr(os, "walk", lambda top: [(d, s, sorted(names)) for d, s, names in walk(top)])
    assert polar_mirror.unredacted_files(box.dest) == full
    monkeypatch.setattr(polar_mirror, "require_free_link", lambda: None)
    assert polar_mirror.main(["--address", "dev-1", "--out", box.dest, "--redact"]) == 2
    assert "".join(f"  {p}\n" for p in full) in capsys.readouterr().err


# ── wifi ─────────────────────────────────────────────────────────────────────────────────────────


def _scan(*rows):
    return wifi_join.parse_scan_results("\n".join("\t".join(r) for r in rows))


def test_a_heading_row_is_no_network_in_either_case():
    assert _scan(("BSSID", "bssid", "-40", "flags", "ssid"), ("bssid / x", "f", "-40", "flags", "ssid")) == []


def test_a_scan_row_keeps_its_access_point_and_its_whole_name():
    got = _scan(("ap-1", "2412", "none", "", "lost"), ("ap-2", "2412", "-50", "[wpa2-psk]", "a", "bX"))
    assert got == [
        {"ssid": "a\tbX", "ssid_hex": b"a\tbX".hex(), "signal": -50, "security": wifi_join.SECURED, "bssid": "ap-2"}
    ]


def test_the_first_of_two_equal_sightings_stays():
    rows = [(ap, "2412", "-50", "", "net") for ap in ("ap-1", "ap-2")]
    assert [n["bssid"] for n in _scan(*rows)] == ["ap-1"]


def test_a_join_refuses_an_unreadable_name_and_gives_the_helper_its_own_time_limit(monkeypatch):
    calls = []

    async def helper(action, args=(), **kw):
        calls.append((action, args, kw["stdin_text"].split("\n")[0], kw["timeout"]))
        return 0, " wlan0 UP 192.0.2.7/24 \n", ""

    monkeypatch.setattr(wifi_uplink, "_run", helper)
    bad = _run(wifi_uplink.join("net", "made-up-pass", ssid_hex="zz"))
    assert bad == {"ok": False, "error": "that network name is not readable — scan again"}
    good = _run(wifi_uplink.join("net", "made-up-pass"))
    assert good == {"ok": True, "ssid": "net", "detail": "wlan0 UP 192.0.2.7/24"}
    # The name goes on stdin as hex, never as an argument.
    assert calls == [("join", (), b"net".hex(), wifi_uplink.JOIN_TIMEOUT)]


def test_a_saved_network_with_no_security_word_comes_back_as_a_secured_one(tmp_path, monkeypatch):
    (tmp_path / "wifi-uplink.json").write_text('{"ssid": "net", "psk": "00"}', encoding="utf-8")
    calls = []

    async def join(ssid, psk, security, **kw):
        calls.append((ssid, psk, security, kw))
        return {"ok": True}

    monkeypatch.setattr(wifi_uplink, "join", join)
    assert _run(wifi_uplink.resume_after_harvest(str(tmp_path), True))[0] is True
    assert calls == [("net", "00", wifi_join.SECURED, {"runner": None, "ssid_hex": None})]


def test_the_saved_network_is_written_as_utf8(tmp_path, monkeypatch):
    seen, real = [], os.fdopen

    def fdopen(fd, mode, **kw):
        seen.append(kw)
        return real(fd, mode, **kw)

    monkeypatch.setattr(wifi_uplink.os, "fdopen", fdopen)
    wifi_uplink.save_network(str(tmp_path), "net", "", security=wifi_join.OPEN)
    assert seen == [{"encoding": "utf-8"}]
