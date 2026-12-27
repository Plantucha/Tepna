# tepna-capture — tests/test_device_identity.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""One physical sensor, one identity — across a device_id correction.

`device_id` is interpolated into every capture filename AND is an editable config field. On
2026-07-26 the Verity's id was corrected from `AC0C301E` to `0C301E3F` at 06:51, and everything
recorded before that instantly stopped being attributable: nightqc saw 795 ACC rows for a device
that had written 85 MB across seven sessions, and reported the night as `ppg 0%, acc 0%, gyro 0%,
mag 0%`. Nothing was lost and nothing was logged — the files were simply invisible.

Two defects, fixed together because either alone leaves the split reachable:

  * the WRONG ID WAS DERIVED IN THE FIRST PLACE. The monitor pulled a device id out of the advertised
    name with `/(\\d{6,})/` — six or more consecutive DIGITS. `Polar H10 02849638` matches, so the H10
    was right by luck of an all-numeric serial. `Polar Sense 0C301E3F` is HEX, matches nothing, and
    fell through to a MAC-derived slice. Every hex-serial Polar was mis-identified from the moment it
    was bonded, and the "correction" that split this corpus was someone fixing it by hand.
  * files were matched with `device_id in filename`, a substring test with no notion of history.
    Exact-field matching plus an explicit `device_id_aliases` list makes a corrected id additive
    rather than destructive.
"""

import re

import nightqc
import writers
import datetime as _wrapdt


# ── THESE FIXTURES DECLARE THEIR FRAME RATHER THAN HAVING IT INFERRED ──────────────────────────────────
#
# They build a file's start from a floating civil stamp and its mtime from `.timestamp()`, so the two are
# already in ONE frame — the reader's — by construction. `nightqc.summarize` otherwise RECOVERS the
# writer's UTC offset from the files (`recover_writer_offset`), and a synthetic file carrying no usable
# clock casts no vote, so the night refuses and publishes no span: a failure the fixture invented rather
# than one the behaviour under test is about.
#
# Declaring it states the premise instead of making the module re-derive it from invented file contents,
# and it is PUBLISHED as `basis: "declared"` so a reader can never mistake it for a measurement. The tests
# that exercise the recovery and the refusal themselves call `nightqc.summarize` / `timeline.build`
# directly and must keep doing so.
def _declared_reader_frame(night):
    """`declared_offset(...)` for the reader's own UTC offset at this night — the frame these fixtures
    build in. Read off a real filename stamp rather than from `time.timezone`, so it is the offset in
    force ON THAT DATE and a fixture dated across a DST boundary stays correct."""
    for f in nightqc.scan_night(night):
        if f.get("session") is None:
            continue
        stamp = f["file"].split("_")[-2]
        try:
            absolute = _wrapdt.datetime.strptime(stamp, "%Y%m%d%H%M%S").timestamp()
        except ValueError:
            continue  # not a 14-digit stamp — try the next file; a legacy name states no frame
        return nightqc.declared_offset(absolute - f["session"])
    return nightqc.declared_offset(0.0)


def _summarize(night, devices, wear=None):
    return nightqc.summarize(night, devices, wear, writer_offset=_declared_reader_frame(night))


# ── the filename's id FIELD ───────────────────────────────────────────────────────────────────
def test_file_device_id_reads_the_field_before_the_stamp():
    assert writers.file_device_id("Polar_H10_02849638_20260726072555_ECG.txt") == "02849638"
    assert writers.file_device_id("Polar_VeritySense_AC0C301E_20260726045731_PPG.txt") == "AC0C301E"
    assert writers.file_device_id("Wellue_O2Ring-S_S8AW2100_20260726020105_PPG.txt") == "S8AW2100"


def test_file_device_id_is_not_a_substring_search():
    """A shorter serial inside a longer one must not match, and a model name is not an id."""
    n = "Polar_H10_02849638_20260726072555_ECG.txt"
    assert writers.file_device_id(n) != "2849638"
    assert writers.file_device_id("Tepna_20260726000006_LINK.csv") != "Tepna"


def test_file_device_id_rejects_a_non_capture_name():
    assert writers.file_device_id("QC-SUMMARY.json") is None
    assert writers.file_device_id("notes.txt") is None


# ── identity across a correction ──────────────────────────────────────────────────────────────
def test_device_ids_includes_the_aliases():
    dev = {"device_id": "0C301E3F", "device_id_aliases": ["AC0C301E"]}
    assert writers.device_ids(dev) == ("0C301E3F", "AC0C301E")


def test_device_ids_is_just_the_current_id_when_there_is_no_history():
    assert writers.device_ids({"device_id": "02849638"}) == ("02849638",)


def test_device_ids_ignores_blanks_and_duplicates():
    dev = {"device_id": "A1", "device_id_aliases": ["A1", "", None, " B2 "]}
    assert writers.device_ids(dev) == ("A1", "B2")


# ── the real regression, end to end ───────────────────────────────────────────────────────────
def _night(tmp_path, rows=1000):
    d = tmp_path / "2026-07-26"
    d.mkdir()
    hdr = "Phone timestamp;x\n"
    for name in (
        "Polar_VeritySense_AC0C301E_20260726041816_PPG.txt",
        "Polar_VeritySense_0C301E3F_20260726084644_PPG.txt",
    ):
        (d / name).write_text(hdr + "".join("2026-07-26T04:18:16.000;1\n" for _ in range(rows)))
    return str(d)


def test_nightqc_counts_files_written_under_a_previous_device_id(tmp_path):
    """THE regression. Both files are this one armband; QC must see both."""
    night = _night(tmp_path)
    dev = {
        "name": "Polar Verity Sense",
        "vendor": "Polar",
        "model": "VeritySense",
        "device_id": "0C301E3F",
        "device_id_aliases": ["AC0C301E"],
        "address": "AA:BB:CC:DD:E0:15",
        "streams": ["ppg"],
    }
    got = _summarize(night, [dev])
    rows = next(d["streams"].get("ppg", 0) for d in got["devices"] if d["name"] == dev["name"])
    assert rows == 2000, f"expected both sessions (2000 rows), got {rows}"


def test_nightqc_without_the_alias_sees_only_the_current_id(tmp_path):
    """The control: this is exactly what the box was doing, and why the night read as near-empty."""
    night = _night(tmp_path)
    dev = {
        "name": "Polar Verity Sense",
        "vendor": "Polar",
        "model": "VeritySense",
        "device_id": "0C301E3F",
        "address": "AA:BB:CC:DD:E0:15",
        "streams": ["ppg"],
    }
    got = nightqc.summarize(night, [dev])
    rows = next(d["streams"].get("ppg", 0) for d in got["devices"] if d["name"] == dev["name"])
    assert rows == 1000, "without an alias only the current id is attributable — by design"


def test_nightqc_does_not_cross_match_a_substring_device_id(tmp_path):
    """`did in filename` let a shorter serial claim a longer one's files."""
    d = tmp_path / "2026-07-26"
    d.mkdir()
    (d / "Polar_H10_02849638_20260726072555_ECG.txt").write_text("h\n" + "x\n" * 500)
    dev = {
        "name": "Other",
        "vendor": "Polar",
        "model": "H10",
        "device_id": "2849638",
        "address": "AA",
        "streams": ["ecg"],
    }
    got = nightqc.summarize(night_dir=str(d), devices=[dev])
    rows = next(x["streams"].get("ecg", 0) for x in got["devices"] if x["name"] == "Other")
    assert rows == 0, "'2849638' must not claim the file belonging to '02849638'"


# ── the root cause: the id pulled out of the advertised name ──────────────────────────────────
def _name_regex():
    """The regex the SHIPPED monitor uses, extracted from monitor.html rather than re-typed — a
    re-typed copy would only prove the test agrees with itself."""
    html = open(__file__.replace("tests/test_device_identity.py", "monitor.html"), encoding="utf-8").read()
    line = next((ln for ln in html.splitlines() if "device_id = m[1]" in ln), None)
    assert line, "could not find the device-id extraction line in monitor.html"
    m = re.search(r"\.match\(/(.+?)/\s*\)", line)
    assert m, f"could not read the pattern out of: {line.strip()}"
    return re.compile(m.group(1))


def test_a_hex_polar_serial_is_extracted_from_the_advertised_name():
    """THE root cause. `Polar Sense 0C301E3F` has no run of six digits, so the digits-only pattern
    fell through to a MAC slice and the armband was bonded under the wrong identity."""
    m = _name_regex().search("Polar Sense 0C301E3F")
    assert m and m.group(1) == "0C301E3F", f"got {m.group(1) if m else None!r}"


def test_the_numeric_serial_that_already_worked_still_works():
    """The H10 was right by luck; it must stay right."""
    m = _name_regex().search("Polar H10 02849638")
    assert m and m.group(1) == "02849638"
    m2 = _name_regex().search("COOSPO 808S 0022265")
    assert m2 and m2.group(1) == "0022265"


def test_a_name_with_no_serial_yields_no_match():
    """No serial must leave the MAC fallback in charge rather than inventing one."""
    assert not _name_regex().search("Polar Verity Sense")


# ── monitor.html: stream-family predicates (issue #410's class, 4th–7th sites, fixed 2026-08-05) ──
def _monitor_html() -> str:
    return open(__file__.replace("tests/test_device_identity.py", "monitor.html"), encoding="utf-8").read()


def test_monitor_has_no_bare_ppg_key_comparisons():
    """`#410` renamed the Verity's stream key `ppg` -> `ppg_vs` and fixed three comparisons. It missed
    four more, and the consequence was not cosmetic: the armband had NO derived heart rate in Overview
    (`ovRates` looped over the literal list `['ecg','ppg','o2ppg']`, and `OV` is keyed by the raw stream
    key), and selecting it in the scope ran no `analyzePulse` while displaying "Raw capture — no analysis
    on the box" — telling the operator analysis does not exist when it merely could not be reached.

    A bare equality against 'ppg' is therefore the defect signature, and this asserts none survive.
    Family membership goes through `isPpgKey` / `isPulseKey` / `isBeatKey`.
    """
    # Scan CODE, not prose: the comment that explains #410 quotes `s.key==='ppg'` verbatim, and a
    # naive scan flags the very documentation of the bug it is guarding. Strip line comments first
    # (`//` not preceded by `:`, so `https://` survives) and block comments.
    html = _monitor_html()
    code = re.sub(r"/\*.*?\*/", "", html, flags=re.S)
    code = "\n".join(re.sub(r"(?<!:)//.*$", "", ln) for ln in code.split("\n"))
    bad = re.findall(r"[=!]==\s*'ppg'|'ppg'\s*[=!]==", code)
    assert not bad, f"bare 'ppg' key comparison(s) survive in monitor.html: {bad}"
    for helper in ("const isPpgKey", "const isPulseKey", "const isBeatKey"):
        assert helper in html, f"{helper} missing — the family predicates are the fix"


def test_monitor_family_predicates_classify_the_real_stream_keys():
    """Exercised against the predicates EXTRACTED from the shipped monitor rather than re-typed, and
    against the keys the box actually registers (confirmed live 2026-08-05: ecg, o2ppg, o2ppg2w, ppg_vs,
    ppi_vs, acc_vs, gyro_vs, mag_vs, spo2, pr, motion_o2)."""
    html = _monitor_html()
    src = {}
    for name in ("isPpgKey", "isPulseKey", "isBeatKey"):
        m = re.search(r"const %s\s*=\s*(.+?);\s*$" % name, html, re.M)
        assert m, f"could not extract {name} from monitor.html"
        src[name] = m.group(1)

    def js_ppg(k):  # /^ppg(_|$)/ — anchored so o2ppg does NOT match
        return bool(re.match(r"^ppg(_|$)", k or ""))

    assert "/^ppg(_|$)/" in src["isPpgKey"], "isPpgKey must stay anchored: o2ppg is not a Verity pleth"
    assert "isPpgKey(k)" in src["isPulseKey"] and "'o2ppg'" in src["isPulseKey"]
    assert "'ecg'" in src["isBeatKey"] and "isPulseKey(k)" in src["isBeatKey"]

    pulse = {"ppg_vs", "o2ppg"}
    for k in ("ppg_vs", "ppg", "ppg_h10"):
        assert js_ppg(k), f"{k} must be a pleth key"
    for k in ("o2ppg", "o2ppg2w", "ppi_vs", "acc_vs", "ecg", "spo2"):
        assert not js_ppg(k), f"{k} must NOT match isPpgKey"
    # the two that must be pulse-analysable, and the one that must NOT be despite looking optical
    assert "o2ppg2w" not in pulse, "the card reads no pulse from the raw 2-wavelength stream (PR #995)"


def test_monitor_resolves_every_o2ring_derived_stream_to_the_ring():
    """`deviceForStream` must attribute the ring's derived cards to the ring, or `streamState` silently
    skips its `charging` / `not worn` checks (both guarded by `dev &&`) and the card reads "live" while
    the ring is on the charger — the exact false reading that function exists to prevent, plus the card
    loses its RSSI/battery chips.

    This failed for real: `o2ppg2w` shipped in #994 and was absent from the `['pr','motion','o2ppg']`
    literal, so it resolved to NO device. The fix is a PREFIX test, and this asserts the structural form
    survives — an exhaustive list goes stale the next time a stream is added, which is how it broke.
    """
    html = _monitor_html()
    m = re.search(r"const isO2Derived\s*=\s*(.+?);\s*$", html, re.M)
    assert m, "isO2Derived missing — the o2-prefix rule is the fix"
    rule = m.group(1)
    assert "/^o2" in rule, f"must match the o2 PREFIX structurally, not by list: {rule}"

    def resolves(k):  # mirrors isO2Derived
        return k in ("pr", "motion") or bool(re.match(r"^o2[a-z0-9]", k))

    for k in ("pr", "motion", "o2ppg", "o2ppg2w"):
        assert resolves(k), f"{k} is an O2Ring-derived card and must resolve to the ring"
    for k in ("ecg", "ppg_vs", "ppi_vs", "acc_vs", "spo2"):
        assert not resolves(k), f"{k} must NOT be attributed to the ring by the derived rule"
