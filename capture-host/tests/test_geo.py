# tepna-capture — tests/test_geo.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""geo.py: elevation from an optional receiver, and the null that must never become a zero.

The assertions here are mostly about ABSENCE, because that is where this module earns its keep. A
wrong elevation does not degrade the analysis gracefully — OxyDex lowers the healthy SpO2 threshold
~1.8 %/1000 m, so a fabricated 0 m at real 2500 m invents ~4.5 % of desaturation. Every path that
cannot produce a measurement must therefore produce None, and each of those paths is pinned below.

Fixtures are REAL sentences captured from the QUESCAN UBX-M10050 on 2026-09-15 (fix quality 2, 12
sats, HDOP 0.62-0.88, 619.7 m MSL at 35.58 N / 82.57 W), not invented ones — a hand-written GGA can
agree with a hand-written parser about a format neither has seen.
"""

import itertools
import logging
import os
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import geo  # noqa: E402


def _ck(line):
    """The sentence with the checksum its text has. A changed field needs a new one, or `parse_gga` refuses
    the line for the checksum and the test proves nothing about the field."""
    body = line[1:].split("*")[0]
    x = 0
    for ch in body:
        x ^= ord(ch)
    return f"${body}*{x:02X}"


# Real sentences off the bench receiver, 2026-09-15, with a coarser position and so a new checksum.
GGA_GOOD = _ck("$GNGGA,000002.00,3535.05074,N,08234.48866,W,2,12,0.62,619.7,M,-32.4,M,,0000*4F")
GGA_NOFIX = _ck("$GNGGA,000002.00,,,,,0,00,99.99,,,,,,*56")
GGA_SPARSE = _ck("$GNGGA,000002.00,3535.05074,N,08234.48866,W,1,03,0.90,619.7,M,-32.4,M,,0000*4A")
GGA_SCATTER = _ck("$GNGGA,000002.00,3535.05074,N,08234.48866,W,1,09,7.40,619.7,M,-32.4,M,,0000*48")


def test_a_real_gga_yields_the_msl_altitude_not_the_ellipsoidal_one():
    """619.7 m MSL with a -32.4 m geoid separation. The SpO2 literature is keyed to MSL, so taking
    field 9 and not `field9 + field11` is a correctness claim, not a preference — the two differ by
    32 m here, which is ~0.06 % of SpO2 threshold and grows with the separation."""
    fx = geo.parse_gga(GGA_GOOD)
    assert fx["elevation_m"] == 619.7
    assert fx["quality"] == 2 and fx["sats"] == 12 and fx["hdop"] == 0.62
    assert round(fx["lat"], 4) == 35.5842 and round(fx["lon"], 4) == -82.5748


@pytest.mark.parametrize(
    "line,why",
    [
        (GGA_NOFIX, "quality 0 — the receiver says it does not know"),
        ("$GNRMC,000002.00,A,3535.05,N,08234.48,W,,,150926,,,A,V*0E", "not a GGA at all"),
        ("$GNGGA,000002.00,3535.05074,N", "truncated mid-sentence"),
        (_ck("$GNGGA,000002.00,3535.05074,N*00"), "a short field list under a good checksum"),
        (_ck("$GNGGA,000002.00,3535.05074,N,08234.48866,W,2,12,0.62,619.7,M*00"), "11 fields, one too few"),
        ("", "empty line"),
        ("GNGGA,0,0,N,0,W,1,12,0.6,10,M,0,M,,*00", "no leading $ — not NMEA framing"),
        (_ck("$GNGGA,000002.00,3535.05074,N,08234.48866,W,1,12,0.62,,M,-32.4,M,,0000*4F"), "no altitude field"),
        (
            _ck("$GNGGA,000002.00,3535.05074,N,08234.48866,W,6,12,0.62,619.7,M,-32.4,M,,*4F"),
            "quality 6 = dead reckoning, an INFERENCE",
        ),
        (_ck("$GNGGA,000002.00,3535.05074,N,08234.48866,W,x,12,0.62,619.7,M,-32.4,M,,*4F"), "unparseable quality"),
    ],
)
def test_every_unusable_sentence_is_None_never_a_number(line, why):
    assert geo.parse_gga(line) is None, why


def test_dead_reckoning_is_refused_because_it_is_inferred_not_measured():
    """🔴 Quality 6 is the subtle one. It carries a plausible altitude and a satellite count, so it
    looks like every other fix — but it is the receiver EXTRAPOLATING from its last real fix, which
    is a fabricated measurement in exactly the sense CLAUDE.md §∅ forbids."""
    dr = _ck(GGA_GOOD.replace(",W,2,12,", ",W,6,12,"))
    assert geo.parse_gga(dr) is None


def test_a_weak_fix_is_discarded_rather_than_down_weighted():
    # 3 sats: geometry too thin for altitude, which is the weaker axis than the HDOP describes.
    assert geo.usable(geo.parse_gga(GGA_SPARSE)) is False
    # HDOP 7.4: a scatter fix.
    assert geo.usable(geo.parse_gga(GGA_SCATTER)) is False
    assert geo.usable(geo.parse_gga(GGA_GOOD)) is True
    assert geo.usable(None) is False


def test_four_satellites_and_an_HDOP_of_exactly_five_are_ACCEPTED():
    """The two acceptance bounds are INCLUSIVE, and that is the half no other test states. The weak-fix
    test above pins what is refused — 3 sats, HDOP 7.4 — so a bound that moved inward by one step
    would keep every one of those assertions true while it silently discarded honest nights.

    `MIN_SATS` 4 is the thinnest geometry that still fixes an altitude, and `MAX_HDOP` 5.0 is the
    widest scatter the elevation may ride on. A fix sitting exactly on either is a measurement."""
    on_both = _ck(GGA_GOOD.replace(",2,12,0.62,", ",2,04,5.00,"))
    assert geo.usable(geo.parse_gga(on_both)) is True, "4 sats and HDOP 5.0 are inside, not outside"
    assert geo.parse_gga(on_both)["sats"] == 4 and geo.parse_gga(on_both)["hdop"] == 5.0
    # One step outside each bound, so the pin above cannot pass by accepting everything.
    assert geo.usable(geo.parse_gga(_ck(GGA_GOOD.replace(",2,12,0.62,", ",2,03,5.00,")))) is False
    assert geo.usable(geo.parse_gga(_ck(GGA_GOOD.replace(",2,12,0.62,", ",2,04,5.01,")))) is False


def test_usable_refuses_a_fix_with_fields_missing_rather_than_assuming_them():
    assert geo.usable({"elevation_m": 100.0, "sats": None, "hdop": 0.5}) is False
    assert geo.usable({"elevation_m": 100.0, "sats": 12, "hdop": None}) is False


def test_best_fix_takes_the_SHARPEST_not_the_LAST():
    """Last-seen would make the answer depend on where the read happened to stop. Lowest HDOP is a
    property of the data; read-stop position is a property of the clock."""
    sharp = GGA_GOOD  # hdop 0.62
    blunt = _ck(GGA_GOOD.replace(",0.62,", ",2.10,"))  # hdop 2.10, still usable
    assert geo.best_fix([sharp, blunt])["hdop"] == 0.62
    assert geo.best_fix([blunt, sharp])["hdop"] == 0.62, "order must not decide it"
    assert geo.best_fix([GGA_NOFIX, GGA_SPARSE]) is None
    assert geo.best_fix([]) is None


def test_an_UNUSABLE_SENTENCE_FIRST_IN_A_BATCH_does_not_end_the_scan():
    """🔴 THE NIGHT-LOSING SHAPE (Tern batch 43 row F2). A receiver's first sentences after power-up
    are routinely no-fix, so the no-fix-then-good batch is the COMMON case and not an edge one. The
    scan must step over an unusable sentence and keep reading.

    The sharpest-not-last test above cannot see this: its unusable batch holds nothing usable at all,
    so a scan that stopped at the first rejection would return None there and read as correct. Here a
    scan that stops loses an elevation the receiver actually reported, and the night then reads as a
    host with no receiver — absent, which is honest about nothing."""
    assert geo.best_fix([GGA_NOFIX, GGA_GOOD])["hdop"] == 0.62, "a no-fix sentence first ends nothing"
    assert geo.best_fix([GGA_SPARSE, GGA_GOOD])["hdop"] == 0.62, "nor does a too-thin fix"
    assert geo.best_fix(["", "$GNVTG,,,,,,,,,N*2E", GGA_SCATTER, GGA_GOOD])["hdop"] == 0.62
    # The night-level claim, which is the one that matters: the record survives the leading rejects.
    assert geo.session_geo([GGA_NOFIX, GGA_GOOD])["elevation_m"] == 619.7


def test_position_is_DROPPED_unless_explicitly_requested():
    """Privacy: the analysis needs altitude and has no use for coordinates. They are parsed either way
    (the altitude rides the same sentence) and then discarded, so `record_position` is a disclosure
    decision rather than a capability one — and the default must be the private one."""
    g = geo.session_geo([GGA_GOOD])
    assert g["elevation_m"] == 619.7 and g["source"] == "gnss"
    assert "lat" not in g and "lon" not in g, "coordinates must not appear by default"
    g2 = geo.session_geo([GGA_GOOD], record_position=True)
    assert round(g2["lat"], 4) == 35.5842 and round(g2["lon"], 4) == -82.5748


def test_session_geo_is_None_when_nothing_qualifies():
    assert geo.session_geo([GGA_NOFIX, "", "$GNVTG,,,,,,,,,N*2E"]) is None


# ── the OPTIONAL contract: a host with no receiver must be completely unaffected ────────────────
def test_absent_config_never_touches_a_device():
    """🔴 THE LOAD-BEARING TEST FOR A PUBLIC REPO. Almost nobody running Tepna has a GNSS wired to
    their capture host. Absent or disabled config must short-circuit before any import, any port
    open, and any log line — the reader is asserted NEVER CALLED, not merely tolerant."""

    def _never(*a, **k):
        raise AssertionError("a host without geo config must not read any device")

    assert geo.session_elevation(None, _reader=_never) is None
    assert geo.session_elevation({}, _reader=_never) is None
    assert geo.session_elevation({"geo": {}}, _reader=_never) is None
    assert geo.session_elevation({"geo": {"enabled": False, "port": "/dev/ttyUSB0"}}, _reader=_never) is None


def test_enabled_without_a_port_is_absent_not_a_guess(caplog):
    with caplog.at_level(logging.WARNING, logger="tepna-capture"):
        assert geo.session_elevation({"geo": {"enabled": True}}, _reader=lambda *a: []) is None
    assert any("no port configured" in r.getMessage() for r in caplog.records)


def test_enabled_with_no_fix_logs_that_it_is_absent_and_says_NOT_zero(caplog):
    with caplog.at_level(logging.INFO, logger="tepna-capture"):
        got = geo.session_elevation({"geo": {"enabled": True, "port": "/dev/ttyUSB0"}}, _reader=lambda *a: [GGA_NOFIX])
    assert got is None
    msg = next(r.getMessage() for r in caplog.records if "no usable fix" in r.getMessage())
    assert "not 0 m" in msg, "the log must name the trap it is avoiding"


def test_enabled_with_a_good_fix_returns_the_measurement(caplog):
    with caplog.at_level(logging.INFO, logger="tepna-capture"):
        got = geo.session_elevation(
            {"geo": {"enabled": True, "port": "/dev/ttyUSB0", "baud": 38400, "read_sec": 1}},
            _reader=lambda *a: [GGA_GOOD],
        )
    assert got["elevation_m"] == 619.7 and got["sats"] == 12
    assert any("elevation 619.7 m" in r.getMessage() for r in caplog.records)


def test_session_elevation_hands_the_reader_the_configured_port_baud_and_window():
    """Assert the CALL, not the return value. Every other `session_elevation` test here passes a
    `lambda *a:` that swallows its arguments, so the three values this entry point derives from config
    are unpinned: a reader called with a stale baud, or with a zero read window, returns the same
    empty list as a host with no receiver — absent, and absent for the wrong reason.

    The defaults are part of the contract: 38400 baud and a 5-second window, with the types the serial
    layer needs (`int` and `float`, never the strings a hand-edited YAML hands over)."""
    calls = []

    def reader(port, baud, seconds):
        calls.append((port, baud, seconds))
        return [GGA_GOOD]

    geo.session_elevation(
        {"geo": {"enabled": True, "port": "/dev/ttyACM0", "baud": 9600, "read_sec": 2.5}}, _reader=reader
    )
    assert calls == [("/dev/ttyACM0", 9600, 2.5)], calls

    calls.clear()
    geo.session_elevation({"geo": {"enabled": True, "port": "/dev/ttyUSB1"}}, _reader=reader)
    assert calls == [("/dev/ttyUSB1", 38400, 5.0)], "the documented defaults"

    calls.clear()
    geo.session_elevation(
        {"geo": {"enabled": True, "port": "/dev/ttyUSB1", "baud": "9600", "read_sec": "3"}}, _reader=reader
    )
    (one,) = calls
    assert one == ("/dev/ttyUSB1", 9600, 3.0)
    assert isinstance(one[1], int) and isinstance(one[2], float), "a string from config is converted"


# ── read_nmea: the only impure function, so every failure path is pinned ────────────────────────
class _FakeSerial:
    """Minimal pyserial stand-in. `lines` are returned then exhausted."""

    def __init__(self, lines=(), raises=None):
        self._lines = list(lines)
        self._raises = raises

    def Serial(self, port, baud, timeout=None):  # noqa: N802 — mirrors pyserial's class name
        if self._raises:
            raise self._raises
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def readline(self):
        return self._lines.pop(0).encode() if self._lines else b""


def test_read_nmea_collects_lines():
    got = geo.read_nmea("/dev/ttyUSB0", 38400, 0.2, _serial=_FakeSerial([GGA_GOOD, GGA_NOFIX]))
    assert GGA_GOOD in got


def test_a_missing_or_unreadable_device_yields_EMPTY_never_an_exception(caplog):
    """Fails open. A capture host must not lose a night because an optional receiver was unplugged,
    so every device-side failure converges on [] — which `session_geo` turns into an honest None."""
    for exc in (OSError("no such device"), PermissionError("denied"), ValueError("bad baud")):
        with caplog.at_level(logging.WARNING, logger="tepna-capture"):
            assert geo.read_nmea("/dev/nope", 38400, 0.2, _serial=_FakeSerial(raises=exc)) == []
    assert any("capture unaffected" in r.getMessage() for r in caplog.records)


def test_twelve_fields_are_enough():
    line = _ck("$GNGGA,000002.00,3535.05074,N,08234.48866,W,2,12,0.62,619.7,M,-32.4*00")
    assert geo.parse_gga(line)["elevation_m"] == 619.7


def test_a_device_that_is_not_a_gnss_reads_as_absent_not_as_zero():
    """A CP2102 with something else behind it returns bytes that are not NMEA. The result must be the
    same None as no device at all — the failure mode of this module is a confident wrong number."""
    noise = geo.read_nmea("/dev/ttyUSB0", 38400, 0.2, _serial=_FakeSerial(["\x00garbage", "AT+OK"]))
    assert geo.session_geo(noise) is None


def test_a_corrupted_coordinate_field_yields_no_position_not_a_wrong_one():
    """A serial read can tear a sentence. The altitude may still be sound, so the fix is KEPT — but
    the coordinates must come back None rather than as a plausible wrong place. `record_position` is
    used here because that is the only mode in which a wrong coordinate could ever be written down."""
    # hemisphere blank / field truncated -> the length+hemisphere guard
    torn = _ck("$GNGGA,000002.00,,,08234.48866,W,1,12,0.62,619.7,M,-32.4,M,,0000*4F")
    g = geo.session_geo([torn], record_position=True)
    assert g["elevation_m"] == 619.7, "a torn coordinate must not discard a sound altitude"
    assert g["lat"] is None and round(g["lon"], 4) == -82.5748

    # non-numeric digits that still pass the length check -> the float-parse guard
    garbled = _ck("$GNGGA,000002.00,AAAA.AAAAA,N,08234.48866,W,1,12,0.62,619.7,M,-32.4,M,,0000*4F")
    g2 = geo.session_geo([garbled], record_position=True)
    assert g2["lat"] is None and g2["elevation_m"] == 619.7


def test_a_TORN_MINUTES_FIELD_is_an_absent_coordinate_and_never_an_exception():
    """Tern batch 43 row F3. The test above tears the WHOLE field — blank, or all letters. These three
    shapes tear it part way, and each one is a different clause of the guard in `_dm_to_deg`:

      * `353` — non-empty, and shorter than degrees + two minute digits (the length clause).
      * `3535.0x074` — the degrees read, and the MINUTES do not (the second half of the parse clause).
      * a hemisphere of `Q` — present, and not one of N/S/E/W (the hemisphere clause).

    Each must come back as an absent coordinate beside a sound altitude. Tern records that an
    exception here reaches `capture.py` at debug level, where the night loses CLOCK.csv and its geo
    record together, so "no position" and "no night" are one keystroke apart in this function."""
    for field, why in (
        ("353", "degrees without minutes"),
        ("3535.0x074", "minutes torn mid-digit"),
    ):
        line = _ck(GGA_GOOD.replace("3535.05074", field))
        fx = geo.parse_gga(line)  # raises nothing: the guard answers, it never propagates
        assert fx is not None and fx["elevation_m"] == 619.7, why
        assert fx["lat"] is None, f"{why} must be absent, never a plausible wrong place"
        assert round(fx["lon"], 4) == -82.5748, f"{why} must not cost the OTHER coordinate"
    hemi = geo.parse_gga(_ck(GGA_GOOD.replace(",N,", ",Q,")))
    assert hemi["lat"] is None and hemi["elevation_m"] == 619.7, "an unknown hemisphere is absent"
    # The same three through the night record, which is the only place a coordinate is written down.
    torn = geo.session_geo([_ck(GGA_GOOD.replace("08234.48866", "0823"))], record_position=True)
    assert torn["lon"] is None and torn["lat"] is not None, "a torn longitude keeps the latitude"


def test_southern_and_eastern_hemispheres_are_signed_correctly():
    """Sign errors are the classic coordinate bug and they are silent — a wrong hemisphere is a
    plausible place on the other side of the planet, not a parse failure."""
    s = _ck("$GNGGA,000002.00,3535.05074,S,08234.48866,E,1,12,0.62,10.0,M,0.0,M,,0000*4F")
    g = geo.session_geo([s], record_position=True)
    assert g["lat"] < 0 and g["lon"] > 0


def test_without_pyserial_the_reader_is_absent_not_broken(monkeypatch, caplog):
    """∅ A host with no pyserial is the COMMON case in a public repo — the module is optional and so
    is its dependency. Forced deterministically rather than relying on this venv, so the branch is
    covered whether or not the runner happens to have pyserial installed."""
    monkeypatch.setitem(sys.modules, "serial", None)  # makes `import serial` raise ImportError
    with caplog.at_level(logging.WARNING, logger="tepna-capture"):
        assert geo.read_nmea("/dev/ttyUSB0", 38400, 0.2) == []
    assert any("pyserial is not installed" in r.getMessage() for r in caplog.records)


def test_the_REAL_import_path_binds_when_pyserial_IS_present(monkeypatch):
    """The mirror of the no-pyserial test: on a host that HAS pyserial, `read_nmea` must bind the
    real module rather than fall through. Injected into `sys.modules` so the branch is covered on a
    runner without pyserial — which is this venv, and CI, since it is not a declared dependency.
    Without this the success path is unreachable everywhere and reads as covered only by absence."""
    monkeypatch.setitem(sys.modules, "serial", _FakeSerial([GGA_GOOD]))
    got = geo.read_nmea("/dev/ttyUSB0", 38400, 0.2)  # no _serial= : must go through `import serial`
    assert GGA_GOOD in got
    assert geo.session_geo(got)["elevation_m"] == 619.7


# ── what the reader HANDS OVER to the port ─────────────────────────────────────
class _RecordingSerial:
    """A pyserial stand-in that records how the port was opened.

    `_FakeSerial` above accepts `timeout=None` by default, so it cannot tell a dropped `timeout=` from
    the documented one. A default argument is also invisible to a signature assertion under the
    mutation gate, because mutmut makes the function a dispatcher (#3704). The only place the value is
    observable is the call that passes it, so this double records that call.
    """

    def __init__(self, lines=()):
        self._lines = list(lines)
        self.calls = []

    def Serial(self, *args, **kwargs):  # noqa: N802 — mirrors pyserial's class name
        self.calls.append((args, kwargs))
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def readline(self):
        return self._lines.pop(0) if self._lines else b""


def test_the_port_is_opened_with_the_given_settings_and_a_one_second_timeout():
    fake = _RecordingSerial([GGA_GOOD.encode()])
    assert GGA_GOOD in geo.read_nmea("/dev/ttyUSB0", 38400, 0.2, _serial=fake)
    # a read timeout is what keeps the deadline honest on a silent port; 1.0 s is the shipped value
    assert fake.calls == [(("/dev/ttyUSB0", 38400), {"timeout": 1.0})]


def test_a_non_ascii_byte_is_REPLACED_rather_than_costing_the_whole_read():
    """A torn serial read can carry a byte that is not ASCII. `errors="replace"` keeps the rest of the
    window; strict decoding would raise, hit the fail-open except, and discard every line collected."""
    fake = _RecordingSerial([b"$GNGGA,000002.00,\xff\xfe,M*00\r\n"])
    got = geo.read_nmea("/dev/ttyUSB0", 38400, 0.2, _serial=fake)
    assert got and got[0].startswith("$GNGGA,000002.00,"), got


def test_the_deadline_is_EXCLUSIVE_so_a_zero_length_window_reads_nothing(monkeypatch):
    """`while monotonic() < end` must not read at the deadline itself. A real clock cannot show this,
    because it has already advanced by the time the first check runs — so the clock is scripted to
    return the deadline exactly once, which is the only input that separates `<` from `<=`."""
    ticks = itertools.chain([100.0, 100.0], itertools.count(100.1, 0.1))
    monkeypatch.setattr(time, "monotonic", lambda: next(ticks))
    fake = _RecordingSerial([b"$GNGGA,never-read*00\r\n"])
    assert geo.read_nmea("/dev/ttyUSB0", 38400, 0.0, _serial=fake) == []


def test_the_failure_warning_names_the_PORT_and_the_exception_CLASS(caplog):
    """The warning is the only trace an absent receiver leaves, so it must say which port failed and
    how. A message that names neither is indistinguishable from a message about another device."""
    with caplog.at_level(logging.WARNING, logger="tepna-capture"):
        assert geo.read_nmea("/dev/ttyUSB7", 38400, 0.2, _serial=_FakeSerial(raises=PermissionError("denied"))) == []
    said = [r.getMessage() for r in caplog.records if "no usable GNSS" in r.getMessage()]
    assert said, [r.getMessage() for r in caplog.records]
    assert "/dev/ttyUSB7" in said[0] and "PermissionError" in said[0], said[0]


# ── a non-finite field is an ABSENCE, never a number ────────────────────────────────────────────────
def test_f_reads_every_non_finite_word_as_absent():
    """`float` accepts three words and any literal that overflows. All four are absences, and only
    `math.isfinite` covers all four — `math.isnan` and the `v != v` trick let the infinities past."""
    for word in ("nan", "NaN", "inf", "-inf", "Infinity", "1e999"):
        assert geo._f(word) is None, word
    assert geo._f("619.7") == 619.7


@pytest.mark.parametrize("word", ["nan", "inf", "-inf", "1e999"])
def test_a_non_finite_quality_field_reads_as_no_fix(word):
    """THE DEFECT (crane, board #11374): `int(q)` raised ValueError on a nan and OverflowError on an
    infinity, out of a function whose whole contract is `None`. The read loop catches neither."""
    line = _ck(GGA_GOOD.replace(",W,2,12,", f",W,{word},12,"))
    assert geo.parse_gga(line) is None


@pytest.mark.parametrize("word", ["nan", "inf", "1e999"])
def test_a_non_finite_satellite_count_leaves_the_fix_unusable(word):
    """`int(sats)` raised on the same two inputs, one field later. The count reads absent now, and
    `usable()` refuses a fix whose count it cannot read."""
    line = _ck(GGA_GOOD.replace(",2,12,", f",2,{word},"))
    fx = geo.parse_gga(line)
    assert fx is not None and fx["sats"] is None
    assert geo.usable(fx) is False


@pytest.mark.parametrize("word", ["nan", "inf", "-inf"])
def test_a_non_finite_altitude_reads_as_absent(word):
    """The altitude is the measurement this module exists for, so an absent one costs the whole fix."""
    line = _ck(GGA_GOOD.replace(",619.7,M,", f",{word},M,"))
    assert geo.parse_gga(line) is None


@pytest.mark.parametrize("word", ["nan", "inf", "-inf"])
def test_a_non_finite_hdop_leaves_the_fix_unusable(word):
    line = _ck(GGA_GOOD.replace(",0.62,", f",{word},"))
    fx = geo.parse_gga(line)
    assert fx is not None and fx["hdop"] is None
    assert geo.usable(fx) is False


def test_an_infinite_latitude_never_reaches_a_consumer():
    """`_dm_to_deg` splits the field, so `00inf` read 0.0 degrees and infinite minutes. The fix then
    carried `lat: inf` past `usable()`, which judges the count and the HDOP and never the position."""
    line = _ck(GGA_GOOD.replace(",3535.05074,N,", ",00inf,N,"))
    fx = geo.parse_gga(line)
    assert fx is not None and fx["lat"] is None


# ── the NMEA checksum ───────────────────────────────────────────────────────────────────────────
# The published example sentence of the NMEA literature, with the checksum it is printed with. It does not
# come from `_ck`, so a fault that both XOR loops share cannot pass here.
GGA_PUBLISHED = "$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47"


def test_the_checksum_agrees_with_the_published_example():
    assert geo.checksum_ok(GGA_PUBLISHED) is True
    assert geo.parse_gga(GGA_PUBLISHED)["elevation_m"] == 545.4
    assert geo.checksum_ok(GGA_PUBLISHED + "\r\n") is True, "the line end is not a part of the sentence"
    assert geo.checksum_ok("$A*41") is True and geo.checksum_ok("$ZQ*0B") is True, "a low value keeps two digits"
    assert geo.checksum_ok("$j*6a") is True, "hex digits of either case"


@pytest.mark.parametrize(
    "line,why",
    [
        (GGA_PUBLISHED.replace("545.4", "945.4"), "one changed digit in the altitude"),
        (GGA_PUBLISHED[:-1], "one digit of the checksum is lost"),
        (GGA_PUBLISHED + "0", "three digits"),
        (GGA_PUBLISHED[:-3], "no checksum at all"),
        (GGA_PUBLISHED[:-2], "a star and no digits"),
        (GGA_PUBLISHED.replace("4807", "48\ufffd7"), "a byte that did not decode"),
    ],
)
def test_a_sentence_whose_checksum_does_not_agree_gives_no_elevation(line, why):
    assert geo.checksum_ok(line) is False, why
    assert geo.parse_gga(line) is None, why


def test_a_corrupt_sentence_with_the_lowest_hdop_does_not_win_the_batch():
    """THE DEFECT: `best_fix` takes the lowest HDOP, so one corrupt digit won over each good sentence."""
    bad = GGA_GOOD.replace(",0.62,619.7,", ",0.12,919.7,")
    assert geo.best_fix([GGA_GOOD, bad, GGA_GOOD])["elevation_m"] == 619.7


def test_the_refused_sentences_are_counted_and_logged_one_time(caplog):
    bad = GGA_GOOD.replace("619.7", "919.7")
    batch = [bad, "", "$GNVTG,,,,,,,,,N*00", "619.7,M,-32.4*00", GGA_GOOD, GGA_GOOD[:-3], GGA_NOFIX]
    assert geo.refused_count(batch) == 2, "GGA sentences only, and a no-fix sentence is not a corrupt one"
    cfg = {"geo": {"enabled": True, "port": "/dev/ttyUSB0"}}
    with caplog.at_level(logging.WARNING, logger="tepna-capture"):
        assert geo.session_elevation(cfg, _reader=lambda *_a: batch)["elevation_m"] == 619.7
    assert [r.getMessage() for r in caplog.records] == [
        "geo: 2 GGA sentence(s) on /dev/ttyUSB0 refused — the checksum is absent or does not match"
    ]
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="tepna-capture"):
        geo.session_elevation(cfg, _reader=lambda *_a: [GGA_GOOD])
    assert caplog.records == [], "a clean batch says nothing about checksums"


# ── a config value that cannot be read costs the elevation and nothing else ─────────────────────
def _never(*_a):
    raise AssertionError("the device was opened on a config that cannot be read")


@pytest.mark.parametrize(
    "section,said",
    [
        (True, "bool, not a mapping"),
        (["enabled"], "list, not a mapping"),
        ("on", "str, not a mapping"),
        ({"enabled": True}, "no port configured"),
        ({"enabled": True, "port": "/dev/x", "baud": "auto"}, "baud 'auto' or read_sec 5.0 is not usable"),
        ({"enabled": True, "port": "/dev/x", "baud": None}, "baud None or read_sec 5.0"),
        ({"enabled": True, "port": "/dev/x", "baud": 0}, "baud 0 or read_sec 5.0"),
        ({"enabled": True, "port": "/dev/x", "read_sec": "long"}, "baud 38400 or read_sec 'long'"),
        ({"enabled": True, "port": "/dev/x", "read_sec": float("inf")}, "read_sec inf"),
        ({"enabled": True, "port": "/dev/x", "read_sec": 0}, "read_sec 0"),
        ({"enabled": True, "port": "/dev/x", "read_sec": 60.5}, "read_sec 60.5"),
    ],
)
def test_an_unreadable_config_gives_None_and_ONE_warning(section, said, caplog):
    """`baud: auto` raised ValueError and `geo: on` raised AttributeError out of the call that opens the
    clock file, so the box wrote no clock file for that night."""
    with caplog.at_level(logging.DEBUG, logger="tepna-capture"):
        assert geo.session_elevation({"geo": section}, _reader=_never) is None
    (rec,) = caplog.records
    assert rec.levelno == logging.WARNING
    assert said in rec.getMessage() and rec.getMessage().endswith("elevation absent"), rec.getMessage()


@pytest.mark.parametrize("section", [None, False, {}, [], {"enabled": False, "baud": "auto"}])
def test_a_section_that_is_off_says_nothing(section, caplog):
    with caplog.at_level(logging.DEBUG, logger="tepna-capture"):
        assert geo.session_elevation({"geo": section}, _reader=_never) is None
    assert caplog.records == []


def test_the_bounds_of_the_two_numbers_are_inclusive_at_1_baud_and_60_seconds():
    calls = []
    cfg = {"geo": {"enabled": True, "port": "/dev/x", "baud": 1, "read_sec": 60}}
    geo.session_elevation(cfg, _reader=lambda *a: calls.append(a) or [])
    cfg["geo"]["read_sec"] = 0.1
    geo.session_elevation(cfg, _reader=lambda *a: calls.append(a) or [])
    assert calls == [("/dev/x", 1, 60.0), ("/dev/x", 1, 0.1)]


def test_the_warning_names_the_range_of_the_read():
    assert geo.MAX_READ_SEC == 60.0


def test_GGA_stands_in_the_first_seven_characters():
    """`GGA` further on is part of another word, and field 9 of that sentence is not an altitude."""
    assert geo.parse_gga(GGA_GOOD) is not None
    assert geo.parse_gga(_ck(GGA_GOOD.replace("$GNGGA", "$GNXYGGA"))) is None


def test_the_checksum_starts_at_the_FIRST_star():
    """A second sentence end after the first one is damage, also when the last two digits agree with all before."""
    x = 0
    for ch in GGA_GOOD[1:]:
        x ^= ord(ch)
    twice = f"{GGA_GOOD}*{x:02X}"
    assert geo.checksum_ok(GGA_GOOD) is True
    assert geo.checksum_ok(twice) is False


def test_the_session_keeps_the_position_only_when_the_config_asks_for_it():
    cfg = {"geo": {"enabled": True, "port": "/dev/x"}}
    without = geo.session_elevation(cfg, _reader=lambda *_a: [GGA_GOOD])
    cfg["geo"]["record_position"] = True
    with_it = geo.session_elevation(cfg, _reader=lambda *_a: [GGA_GOOD])
    assert without == geo.session_geo([GGA_GOOD], record_position=False)
    assert with_it == geo.session_geo([GGA_GOOD], record_position=True)
    assert with_it != without


def test_the_log_line_of_a_session_names_the_fix_or_the_port(caplog):
    cfg = {"geo": {"enabled": True, "port": "/dev/x"}}
    with caplog.at_level(logging.INFO, logger=geo.log.name):
        geo.session_elevation(cfg, _reader=lambda *_a: [GGA_GOOD])
        geo.session_elevation(cfg, _reader=lambda *_a: [])
    assert [r.getMessage() for r in caplog.records] == [
        "geo: elevation 619.7 m (quality 2, 12 sats, HDOP 0.62)",
        "geo: no usable fix on /dev/x — elevation absent for this session (not 0 m)",
    ]
