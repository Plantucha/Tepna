# tepna-capture — tests/test_night_report.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The morning report's whole job is to be unable to overstate a night. Every test here is a form of
# that one question: when an input is missing, does the report say so, or does it print a number?
#
# The shapes are taken from the REAL 2026-09-06 summary on the box, including the fact that it carries
# no `class_b` key at all — a summary written by a daemon predating the back-check. That is not a
# hypothetical: it is what the first night this report would have run on actually looked like.

import datetime as dt
import json

import cpap_edf_writer
import night_report as nr
import pytest
from _srcscan import module_source

REAL_DEVICES = [
    {
        "name": "Wellue O2Ring-S",
        "streams": {"spo2": 34964, "ppg": 4507305, "ppg2w": 7158455},
        "coverage": {"spo2": 0.52, "ppg": 0.53},
    },
    {"name": "Polar H10 02849638", "streams": {"ecg": 31878900}},
]
REAL_SUMMARY = {"night": "2026-09-06", "ok": False, "span_sec": 67730, "devices": REAL_DEVICES}

#: 🔴 THE REAL class-B BLOCKS, copied from /srv/tepna/captures/2026-09-08/QC-SUMMARY.json on the box.
#: `nightqc.class_b_runs` returns `{"stream", "held", "rows", "clips", "file", "columns"}` where
#: **`clips` is a DICT** of `{channel: number_of_clip_regions}` — NOT a list, and NOT under a key
#: called `clip`. An earlier version of these tests invented the shape the code had also invented, so
#: both agreed and neither was right: every night reported "0 spans, back-check ok" while this very
#: night carried 25 clipped ppg regions. The fixture is the thing that decides whether this file can
#: see that class of bug at all, so it is copied, never composed.
REAL_CLASS_B = [
    {
        "stream": "ppg",
        "held": None,
        "rows": 25,
        "clips": {"ppg": 25},
        "file": "Wellue_O2Ring-S_S8AW2100_20260908034935_PPG.txt",
        "columns": 1,
    },
    {
        "stream": "ppg2w",
        "held": None,
        "rows": 0,
        "clips": {"ppg2w:ch0": 0, "ppg2w:ch1": 0},
        "file": "Wellue_O2Ring-S_S8AW2100_20260908034935_PPG2W.txt",
        "columns": 2,
    },
]


def test_the_real_night_reports_hours_and_says_unknown_for_everything_absent():
    """The 2026-09-06 night exactly as it sits on the box: a ring that measured, no back-check key,
    no sniffer verdict. Two readings and two absences, and the absences must be words."""
    r = nr.build("2026-09-06", REAL_SUMMARY, None)
    assert r["line"] == ("2026-09-06: ring 9.7 h, unknown spans, back-check unknown, sniffer coverage unknown ?")
    assert r["ring_hours"] == 34964 / 3600
    assert r["spans"] is None and r["back_check"] == "unknown"


def test_nothing_at_all_is_all_unknown_and_never_zero():
    """No summary, no verdict — the shape of a night the box never wrote. Every field is the word,
    and the line must contain no digit that could be read as a measurement."""
    r = nr.build("2026-09-07", None, None)
    assert r["line"] == ("2026-09-07: ring unknown h, unknown spans, back-check unknown, sniffer coverage unknown ?")
    assert r["ring_hours"] is None and r["spans"] is None
    assert "0" not in r["line"].split(":", 1)[1], "a zero here would be a measurement nobody took"


#: A CLEAN block — examined and found nothing. Since 2026-09-23 "clean" must be expressed this way
#: rather than as `class_b: []`: an empty list means the producer EXAMINED NOTHING (`class_b_quality`
#: skips an unreadable/headerless/short file with `continue`), so it is `unknown`, not `ok`.
CLEAN_BLOCK = [
    {
        "stream": "ppg",
        "held": None,
        "rows": 0,
        "clips": {"ppg": 0},
        "file": "Wellue_O2Ring-S_S8AW2100_20260908034935_PPG.txt",
        "columns": 1,
    }
]


def test_an_EMPTY_back_check_is_UNKNOWN_because_an_empty_list_examined_NOTHING():
    """⚠️ THIS TEST PINNED THE DEFECT AS THE SPEC UNTIL 2026-09-23. It asserted
    `back_check(class_b=[]) == ("ok", 0, 0)` on the reasoning that *"`class_b: []` means it LOOKED and
    found nothing"* — and that premise is contradicted by the producer, in writing.

    `nightqc.class_b_quality` SKIPS a file it cannot judge — unreadable, no waveform column, under the
    minimum run — with `continue`. So `[]` is also what a night produces when every PPG file was
    skipped, i.e. when it examined NOTHING. `nightqc.backcheck_verdict`'s own docstring names this
    exact path and states the rule: *"a clean verdict about files nobody examined cannot be written"*.
    `render`'s footer says it a third time: *"A missing input is never a 0."*

    So an empty list is `unknown`, and "clean" must be expressed as a block that was EXAMINED and
    carried nothing (CLEAN_BLOCK) — which is a different claim and the only one the data supports."""
    assert nr.back_check(dict(REAL_SUMMARY, class_b=[])) == ("unknown", None, None)
    assert nr.back_check(dict(REAL_SUMMARY, class_b=[1, "x", None])) == ("unknown", None, None), (
        "blocks that are not dicts are skipped, so this also examined nothing"
    )
    assert nr.back_check(dict(REAL_SUMMARY, class_b=CLEAN_BLOCK)) == ("ok", 0, 0), (
        "EXAMINED and found nothing is the only shape that may read ok"
    )
    assert nr.back_check(REAL_SUMMARY) == ("unknown", None, None), "an absent key never ran"
    assert nr.back_check(None) == ("unknown", None, None)
    assert nr.back_check({"class_b": "not a list"}) == ("unknown", None, None)


def test_the_REAL_night_that_was_being_reported_as_CLEAN_is_not_clean():
    """🔴 The regression. This is `/srv/tepna/captures/2026-09-08`'s own class-B blocks, and before the
    key and the type were corrected this night rendered "0 spans, back-check ok" — a fabricated clean
    verdict on a night with 25 clipped ppg regions. Its summary counts the regions and holds no record
    count, so nobody can say what share they are: the word is `unknown`, and never `ok`."""
    r = nr.build("2026-09-08", dict(REAL_SUMMARY, class_b=REAL_CLASS_B), None)
    assert r["spans"] == 25 and r["back_check"] == "unknown"
    assert "25 spans, back-check unknown" in r["line"]
    assert "0 spans" not in r["line"]


def test_clip_regions_are_summed_ACROSS_channels_and_blocks():
    """`clips` is per CHANNEL — a two-column stream reports `ppg2w:ch0` and `ppg2w:ch1` separately —
    so the night's total is the sum over every channel of every block, not a count of either."""
    blocks = [
        {"stream": "ppg", "held": None, "clips": {"ppg": 2}},
        {"stream": "ppg2w", "held": None, "clips": {"ppg2w:ch0": 3, "ppg2w:ch1": 1}},
        {"stream": "acc", "held": None, "clips": {}},
    ]
    assert nr.back_check({"class_b": blocks}) == ("unknown", 6, 0)


def test_the_fallback_has_the_same_limit_as_the_verdict():
    def block(n):
        row = {"stream": "ppg", "rule": "clip", "n_samples": n}
        return {"stream": "ppg", "held": None, "clips": {"ppg": 1}, "rows": [row], "n_records": 1_000}

    unsized = {"stream": "ppg", "held": None, "clips": {"ppg": 2}}
    assert nr.back_check({"class_b": [block(10)]}) == ("ok", 1, 0)
    assert nr.back_check({"class_b": [block(11)]}) == ("fail", 1, 0)
    assert nr.back_check({"class_b": [unsized, block(11)]}) == ("fail", 3, 0), "a known failure is not hidden"
    assert nr.back_check({"class_b": [None, block(11)]}) == ("fail", 1, 0), "an unreadable block ends no scan"


def test_a_ring_absent_from_the_summary_is_unknown_hours_not_zero():
    """A night with no ring entry is a night nobody can speak for. 0.0 would claim the ring was there
    and measured nothing, which is a different and much worse statement."""
    assert nr.build("2026-09-09", {"devices": [{"name": "Polar H10"}]}, None)["ring_hours"] is None
    assert nr.build("2026-09-09", {"devices": []}, None)["ring_hours"] is None
    # …but a ring that genuinely recorded nothing IS zero, and must not be hidden as unknown.
    zero = nr.build("2026-09-09", {"devices": [{"name": "Wellue O2Ring-S", "streams": {"spo2": 0}}]}, None)
    assert zero["ring_hours"] == 0.0 and "ring 0.0 h" in zero["line"]
    # The third case, and the one between the other two: the ring IS in the summary but its SpO2
    # count is missing or unreadable. Nobody can say how long it ran, so it is `unknown` — reading a
    # broken count as 0.0 would report a ring that was present and idle, which is a different night.
    for streams in ({}, {"spo2": None}, {"spo2": "34964"}):
        blind = nr.build("2026-09-09", {"devices": [{"name": "Wellue O2Ring-S", "streams": streams}]}, None)
        assert blind["ring_hours"] is None, streams
        assert "ring unknown h" in blind["line"], streams


def test_the_sniffer_verdict_is_read_from_the_audit_line_and_the_coverage_line():
    ok = nr.sniffer_verdict("AIR AUDIT: OK\n  coverage        : 0.51 (462.1 s) of 900 s requested\n")
    assert ok == ("pass", "0.51")
    bad = nr.sniffer_verdict("AIR AUDIT: FAILED — window: captured 40 s\n  coverage        : 0.04 (40 s)\n")
    assert bad == ("fail", "0.04")
    assert nr.sniffer_verdict(None) == ("unknown", "unknown"), "no verdict is not a clean one"
    assert nr.sniffer_verdict("") == ("unknown", "unknown")
    # A file that exists but carries no verdict line at all — truncated, or a future format.
    assert nr.sniffer_verdict("something else entirely\n") == ("unknown", "unknown")


def test_the_tick_is_only_for_a_PASS_and_the_absent_case_gets_a_question_mark():
    """✓ is a claim. An audit that did not run gets `?`, never ✓ and never ✗ — the reader must be able
    to tell "clean" from "we did not look" at a glance, which is the entire point of the glyph."""
    v = "AIR AUDIT: OK\n  coverage        : 0.98 (880 s) of 900 s requested\n"
    assert "0.98 ✓" in nr.build("2026-09-10", REAL_SUMMARY, v)["line"]
    assert "unknown ?" in nr.build("2026-09-10", REAL_SUMMARY, None)["line"]
    assert (
        "0.04 ✗"
        in nr.build("2026-09-10", REAL_SUMMARY, "AIR AUDIT: FAILED — x\n  coverage        : 0.04 (40 s)\n")["line"]
    )


def test_read_night_treats_every_unreadable_input_as_absent(tmp_path):
    """Permissions, a truncated JSON, a directory that is not there: all of them are `unknown`, and
    none of them raises. A report that crashes on a bad night tells the operator nothing at all."""
    (tmp_path / "2026-09-11").mkdir()
    r = nr.read_night(str(tmp_path), "2026-09-11", str(tmp_path / "no-such-sniffer-dir"))
    assert r["back_check"] == "unknown" and r["sniffer"] == "unknown"
    (tmp_path / "2026-09-11" / "QC-SUMMARY.json").write_text("{ truncated", encoding="utf-8")
    assert nr.read_night(str(tmp_path), "2026-09-11")["ring_hours"] is None
    # A sniffer directory that EXISTS and holds no verdict yet — which is this box's state today,
    # because the nightly sniffer timer is not installed. It is the production default path, so it
    # must read `unknown` and not raise on the empty listing.
    empty = tmp_path / "sniffer-not-yet"
    empty.mkdir()
    quiet = nr.read_night(str(tmp_path), "2026-09-11", str(empty))
    assert quiet["sniffer"] == "unknown" and quiet["coverage"] == "unknown"


def _sensor_file(night, hhmmss="001500", day=None):
    """One empty sensor file in the folder `night`, with the start stamp that the report reads."""
    stamp = (day or night.name).replace("-", "") + "_" + hhmmss
    night.joinpath("Polar_H10_AABBCCDD_%s_ECG.txt" % stamp).write_text("")


def test_read_night_takes_the_verdict_of_its_night_and_renders_the_file(tmp_path):
    night = tmp_path / "2026-09-12"
    night.mkdir()
    _sensor_file(night)
    night.joinpath("QC-SUMMARY.json").write_text(json.dumps(dict(REAL_SUMMARY, class_b=CLEAN_BLOCK)), encoding="utf-8")
    sniff = tmp_path / "sniffer"
    sniff.mkdir()
    sniff.joinpath("nightly-20260911-0300.pcap.verdict.txt").write_text(
        "AIR AUDIT: FAILED — old\n  coverage        : 0.10 (90 s)\n", encoding="utf-8"
    )
    sniff.joinpath("nightly-20260912-0300.pcap.verdict.txt").write_text(
        "AIR AUDIT: OK\n  coverage        : 0.97 (873 s)\n", encoding="utf-8"
    )
    r = nr.read_night(str(tmp_path), "2026-09-12", str(sniff))
    assert r["coverage"] == "0.97", "the audit after the first recording is this night's, not the first one listed"
    body = nr.render(r)
    assert body.splitlines()[0] == r["line"]
    assert "back_check   ok" in body and "0 spans" in r["line"]


def test_no_function_here_accepts_or_returns_the_webhook_url():
    """The URL carries a token. This module builds TEXT and never touches delivery, so no future edit
    can leak the secret through the report file — `alerts.Notifier` owns the URL and never logs it."""
    src = module_source("night_report.py")
    for forbidden in ("webhook_url", "requests.post", "urlopen", "ntfy"):
        assert forbidden not in src, f"{forbidden} must not appear in the report builder"


def test_main_prints_ONLY_the_line_and_writes_the_file(tmp_path, capsys):
    """The caller pipes stdout straight into the notifier, so anything else printed there would end up
    in the operator's phone notification — and a stray traceback line would end up in the webhook."""
    night = tmp_path / "2026-09-13"
    night.mkdir()
    night.joinpath("QC-SUMMARY.json").write_text(json.dumps(dict(REAL_SUMMARY, class_b=CLEAN_BLOCK)), encoding="utf-8")
    assert nr.main([str(tmp_path), "2026-09-13"]) == 0
    out = capsys.readouterr().out.strip().splitlines()
    assert len(out) == 1 and out[0].startswith("2026-09-13: ring 9.7 h, 0 spans, back-check ok")
    body = night.joinpath("NIGHT-REPORT.txt").read_text(encoding="utf-8")
    assert body.splitlines()[0] == out[0]


def test_main_still_reports_when_the_night_is_unwritable(tmp_path, capsys):
    """A report that fails on a bad night reports nothing, and a bad night is exactly when it is read.
    The file may be impossible; the LINE must still reach the operator, and it must say that there is no
    file: a line in the journal alone read as a normal morning."""
    assert nr.main([str(tmp_path), "2026-09-14"]) == nr.UNSAVED == 3  # the night dir does not exist at all
    out = capsys.readouterr()
    assert out.out.endswith("sniffer coverage unknown ? — the report file was not written\n")
    assert "could not write" in out.err


def test_main_rejects_a_wrong_argument_count_rather_than_guessing(capsys):
    assert nr.main([]) == 2 and nr.main(["a"]) == 2 and nr.main(["a", "b", "c", "d"]) == 2
    assert "usage:" in capsys.readouterr().err


# ── the gaps mutation testing found ──────────────────────────────────────────────────────────────
# Each of these was a surviving mutant: a line that could be changed with the suite staying green.
# They are grouped here because they share a shape — every one is an input the report can actually
# receive and that no test had ever handed it.


def test_a_back_check_BLOCK_whose_clip_is_not_a_list_contributes_no_spans():
    """A malformed block must not become a span. Counting it as one turns a summary this code cannot
    read into a `fail` verdict — inventing a clipped span nobody measured, which is the same
    fabrication as reporting a number for an absent input, one level in."""
    # A malformed DICT was examined and carried nothing countable — that is `ok`.
    for broken in ({}, {"clips": None}, {"clips": "3"}, {"clips": 7}, {"clips": []}):
        got = nr.back_check({"class_b": [broken]})
        assert got == ("ok", 0, 0), broken
    # A NON-dict is skipped by `continue`, so a list of only those examined NOTHING — `unknown`, not
    # `ok`. Split out 2026-09-23: this loop used to lump the two together and assert `ok` for both,
    # which is the same flattening the empty-list case was making one level up.
    for not_a_block in (None, "nope", 7, []):
        assert nr.back_check({"class_b": [not_a_block]}) == ("unknown", None, None), not_a_block
    mixed = nr.back_check({"class_b": [{"clips": {"ppg": 2}}, {"clips": "nonsense"}]})
    assert mixed == ("unknown", 2, 0), "the readable block still counts, the unreadable one adds nothing"
    # A non-integer or negative count is not a region count and must not become one.
    assert nr.back_check({"class_b": [{"clips": {"a": "5", "b": True, "c": -1, "d": 2}}]}) == ("unknown", 2, 0)


def test_main_ACCEPTS_a_sniffer_directory_as_its_third_argument_and_uses_it(tmp_path, capsys):
    """`main` takes three arguments, and the third is the one the shell script always passes. Nothing
    exercised that path end-to-end, so a `main` that ignored it — or rejected three arguments outright
    — would have passed every test while the deployed script called it exactly that way."""
    night = tmp_path / "2026-09-15"
    night.mkdir()
    _sensor_file(night)
    night.joinpath("QC-SUMMARY.json").write_text(json.dumps(dict(REAL_SUMMARY, class_b=CLEAN_BLOCK)), encoding="utf-8")
    sniff = tmp_path / "sniffer"
    sniff.mkdir()
    sniff.joinpath("nightly-20260915-0300.pcap.verdict.txt").write_text(
        "AIR AUDIT: OK\n  coverage        : 0.93 (837 s)\n", encoding="utf-8"
    )
    assert nr.main([str(tmp_path), "2026-09-15", str(sniff)]) == 0
    line = capsys.readouterr().out.strip()
    assert "sniffer coverage 0.93 ✓" in line, "the third argument must actually reach the verdict"
    assert "2026-09-15" in line


def test_NOT_OK_is_not_OK():
    """🔴 The verdict word is read out of a fixed-width slice of the audit line, and the slice's width
    is what stops a longer phrase leaking a false pass. "AIR AUDIT: NOT OK" must never read as a pass —
    a wider window would find the "OK" in "NOT OK" and report a clean night for a failed audit."""
    assert nr.sniffer_verdict("AIR AUDIT: NOT OK\n  coverage        : 0.90 (1 s)\n")[0] != "pass"
    assert nr.sniffer_verdict("AIR AUDIT: OK\n")[0] == "pass", "…while the real thing still passes"


def test_a_second_AIR_AUDIT_marker_does_not_move_which_verdict_is_read():
    """The verdict is taken from the FIRST marker on the line. A file that quotes the phrase after its
    own verdict — a message, a path, a previous run echoed back — must not flip the reading."""
    assert nr.sniffer_verdict("AIR AUDIT: FAILED — see AIR AUDIT: OK from 09-14\n")[0] == "fail"


def test_a_COLON_inside_the_coverage_value_does_not_move_where_the_number_is_read():
    """The number is everything after the FIRST colon, not the last. A tail carrying its own colon —
    a duration, a timestamp — would otherwise hand back the fragment after that one instead."""
    got = nr.sniffer_verdict("AIR AUDIT: OK\n  coverage        : 0.42 (elapsed 1:23)\n")
    assert got == ("pass", "0.42")


def test_an_AIR_AUDIT_line_with_an_UNRECOGNISED_word_is_a_QUESTION_MARK_not_a_CROSS():
    """🔴 "We did not look" and "it failed" are different facts and get different glyphs. A verdict
    line the parser does not recognise — a future wording, a truncated write, `AIR AUDIT: pending` —
    must fall back to `unknown`/`?`, never to `fail`/`✗`. Reporting a failed audit for one nobody could
    read manufactures a finding, which is the same class of lie as reporting a number for an absence."""
    for line in ("AIR AUDIT: pending\n", "AIR AUDIT: \n", "AIR AUDIT: INCONCLUSIVE — no packets\n"):
        assert nr.sniffer_verdict(line)[0] == "unknown", line
        assert "unknown ?" in nr.build("2026-09-17", REAL_SUMMARY, line)["line"], line
    # …and a recognised one is still read, so the fallback has not swallowed the real cases.
    assert nr.sniffer_verdict("AIR AUDIT: OK\n")[0] == "pass"
    assert nr.sniffer_verdict("AIR AUDIT: FAILED — x\n")[0] == "fail"


def test_a_HELD_stream_FAILS_the_check_even_though_it_reports_ZERO_clips():
    """🔴 The second half of the same bug, and the worse half. `class_b_runs` reports a held stream
    INSTEAD of clip regions — `clips` is then `{}` — because a stream frozen at one value for its whole
    length is ONE fact, not thousands. So a night where the ring's optical stream was pinned throughout
    has zero clips, and the old code called that `ok`: a total sensor failure reported as a clean night.
    It is counted separately rather than folded in, because "25 clipped regions" and "the sensor was
    pinned all night" call for different actions."""
    held = [{"stream": "ppg", "held": {"ratio": 0.99}, "rows": 1, "clips": {}}]
    assert nr.back_check({"class_b": held}) == ("fail", 0, 1)
    r = nr.build("2026-09-08", {"devices": [], "class_b": held}, None)
    assert r["held"] == 1
    line = r["line"]
    assert "0 spans (1 held), back-check fail" in line
    # Both findings at once, and neither hides the other.
    both = nr.back_check({"class_b": held + [{"stream": "ppg2w", "held": None, "clips": {"ppg2w:ch0": 4}}]})
    assert both == ("fail", 4, 1)


def test_a_clean_night_does_not_grow_a_permanent_zero_held_note():
    """The held count is shown only when there IS one. A standing "(0 held)" would be one more number
    a reader learns to skip, and this line has to stay readable on a phone at breakfast."""
    clean = nr.build("2026-09-08", dict(REAL_SUMMARY, class_b=CLEAN_BLOCK), None)["line"]
    assert "held" not in clean and "0 spans, back-check ok" in clean


def test_held_streams_are_COUNTED_not_latched_at_one():
    """`held += 1` mutated to `held = 1` is invisible until a night holds TWO streams — and a night
    where both the ring's optical channels are pinned is exactly the night the count matters, because
    "1 held" and "2 held" are different statements about how much of the recording is untrustworthy."""
    two = [
        {"stream": "ppg", "held": {"ratio": 0.99}, "clips": {}},
        {"stream": "ppg2w", "held": {"ratio": 0.97}, "clips": {}},
    ]
    assert nr.back_check({"class_b": two}) == ("fail", 0, 2)
    assert "(2 held)" in nr.build("2026-09-08", {"devices": [], "class_b": two}, None)["line"]
    three = two + [{"stream": "acc", "held": {"ratio": 1.0}, "clips": {"acc": 4}}]
    assert nr.back_check({"class_b": three}) == ("fail", 4, 3)


# ── ALLAN-STABILITY-GAPS §2.4 — the clock line, in the report file and not in the digest ──────────


def _summary_with_arrival(rows):
    return {"devices": {}, "arrival": rows}


def test_clock_line_names_noise_sigma_n_and_gap_per_stream():
    rows = [
        {
            "device": "Polar H10 02849638",
            "meas": "ecg",
            "stability": {
                "ok": True,
                "adev_min": 0.0123,
                "optimal_tau": 64.0,
                "n": 67715,
                "classification": {"noise": "white-frequency", "candidates": None},
            },
            "tau0_uniformity": {"ratio": 1.04, "median": 0.55, "max_gap": 96.8, "n": 67715},
        }
    ]
    lines = nr.clock_lines(_summary_with_arrival(rows))
    assert lines == ["clock H10/ecg: white-frequency · σ_y(τ_opt=64 s)=12.30 ppm · n=67715 · max_gap=96.8×median"]
    rep = nr.build("2026-09-12", _summary_with_arrival(rows), None)
    assert rep["clock"] == lines
    assert "clock H10/ecg" not in rep["line"]  # the digest is untouched
    assert "clock H10/ecg: white-frequency" in nr.render(rep)


def test_clock_line_says_refused_with_the_candidates_and_unknown_for_absent_fields():
    rows = [
        {
            "device": "Polar VeritySense 0C301E3F",
            "meas": "ppg",
            "stability": {
                "ok": True,
                "adev_min": 0.002,
                "classification": {"noise": None, "candidates": ["white-frequency", "flicker-frequency"]},
            },
            # no optimal_tau, no n, no tau0_uniformity — an older QC record
        }
    ]
    (line,) = nr.clock_lines(_summary_with_arrival(rows))
    assert line.startswith("clock VeritySense/ppg: refused(white-frequency/flicker-frequency)")
    assert "τ_opt=unknown s" in line and "n=unknown" in line and "max_gap=unknown×median" in line
    assert "=2.00 ppm" in line


def test_clock_line_skips_streams_without_a_stability_verdict_and_tolerates_junk():
    rows = [
        {"device": "Polar H10 X", "meas": "acc", "stability": {"ok": False, "reason": "too-few-taus"}},
        {"device": "Polar H10 X", "meas": "ecg"},
        "not a row",
        None,
    ]
    assert nr.clock_lines(_summary_with_arrival(rows)) == []
    assert nr.clock_lines(None) == []
    assert nr.clock_lines({"arrival": "junk"}) == []
    assert nr.build("n", None, None)["clock"] == []


# ── THE FIRST CONSUMER OF A VERDICT OBJECT ON THE BOX (VERDICT-CONTRACT §3b) ────────────────────────


def _bc(status, clips=3, held=1, reason="x"):
    return {
        "schema": "tepna.verdict/1",
        "gate": "night-backcheck",
        "status": status,
        "population": {"checked": 2, "eligible": 2, "excluded": 0},
        "criterion": {
            "name": "largest_share_of_one_file_clipped_or_held",
            "threshold": 0.01,
            "unit": "share of records",
            "direction": "lte",
        },
        "result": {"clip_regions": clips, "held_streams": held, "files": {}},
        "evidence": ["capture-host/nightqc.py"],
        "reason": None if status == "PASS" else reason,
        "producedBy": {"tool": "capture-host/nightqc.py", "commit": "abc"},
        "at": "2026-09-21T09:00:00Z",
        "scope": "internal",
    }


def test_the_back_check_field_reads_the_verdict_object_before_the_prose():
    assert nr.back_check_from_verdict(_bc("PASS", 0, 0)) == ("ok", 0, 0)
    assert nr.back_check_from_verdict(_bc("FAIL", 25, 1)) == ("fail", 25, 1)
    for st in ("NOT_RUN", "UNKNOWN", "UNDERPOWERED", "SHORTFALL", "NOT_APPLICABLE"):
        assert nr.back_check_from_verdict(_bc(st))[0] == nr.UNKNOWN, st
    # not the object at all → None, so the caller falls back; never a fabricated ok
    assert nr.back_check_from_verdict(None) is None
    assert nr.back_check_from_verdict({"schema": "tepna.verdict/1", "gate": "night-qc", "status": "PASS"}) is None
    assert nr.back_check_from_verdict({"schema": "other", "gate": "night-backcheck", "status": "PASS"}) is None


def test_build_prefers_the_object_and_falls_back_to_class_b_when_it_is_absent():
    # the summary's class_b says 25 clips; the object says the check was NOT_RUN → the line says unknown
    r = nr.build("2026-09-08", {"class_b": REAL_CLASS_B}, None, _bc("NOT_RUN", None, None, "no file"))
    assert r["back_check"] == nr.UNKNOWN and r["spans"] is None
    r = nr.build("2026-09-08", {"class_b": REAL_CLASS_B}, None, None)  # no object: the old path
    assert r["back_check"] == "unknown" and r["spans"] == 25
    r = nr.build("2026-09-08", {"class_b": REAL_CLASS_B}, None, _bc("PASS", 0, 0))
    assert r["back_check"] == "ok" and "back-check ok" in r["line"]


def test_read_night_picks_up_the_verdict_file_beside_the_summary(tmp_path):
    d = tmp_path / "2026-09-19"
    d.mkdir()
    (d / "QC-SUMMARY.json").write_text(json.dumps({"class_b": REAL_CLASS_B}))
    (d / "BACKCHECK-VERDICT.json").write_text(json.dumps(_bc("PASS", 0, 0)))
    r = nr.read_night(str(tmp_path), "2026-09-19")
    assert r["back_check"] == "ok" and r["spans"] == 0
    (d / "BACKCHECK-VERDICT.json").write_text("{not json")
    r = nr.read_night(str(tmp_path), "2026-09-19")
    assert r["back_check"] == "unknown" and r["spans"] == 25  # unreadable object → the fallback, honestly


def test_the_restart_pair_renders_each_half_or_unknown_and_never_raises(tmp_path, capsys):
    """API sweep, 2026-12-13 — `night_report.build`, the `restarts` field. An absent harm term read as the
    word None ("3 (None inside a capture)"), and a start count that is not a number raised TypeError out of
    `build`, so `main` printed nothing and wrote nothing — on exactly the bad night it exists for."""
    r = nr.build("2026-12-13", {"daemon": {"starts": 3}}, None)
    assert r["restarts"] == "3 (unknown inside a capture)", r["restarts"]
    r = nr.build("2026-12-13", {"daemon": {"starts": 3, "inside_capture": 1}}, None)
    assert r["restarts"] == "3 (1 inside a capture)", r["restarts"]
    for ins in ("1", True, None):
        r = nr.build("2026-12-13", {"daemon": {"starts": 2, "inside_capture": ins}}, None)
        assert r["restarts"] == "2 (unknown inside a capture)", (ins, r["restarts"])
    for junk in ("3", True, 3.5, [3]):
        r = nr.build("2026-12-13", {"daemon": {"starts": junk, "inside_capture": 1}}, None)
        assert r["restarts"] == nr.UNKNOWN, (junk, r["restarts"])
    assert nr.build("2026-12-13", {"daemon": ["not", "a", "block"]}, None)["restarts"] == nr.UNKNOWN
    d = tmp_path / "2026-12-13"
    d.mkdir()
    (d / "QC-SUMMARY.json").write_text(json.dumps({"daemon": {"starts": "three", "inside_capture": 1}}))
    assert nr.main([str(tmp_path), "2026-12-13"]) == 0
    assert capsys.readouterr().out.startswith("2026-12-13: ring unknown h")
    assert "restarts     unknown" in (d / "NIGHT-REPORT.txt").read_text()


def test_the_whole_file_of_a_night_with_readings_and_of_a_night_with_none(tmp_path):
    summary = {"devices": REAL_DEVICES, "daemon": {"starts": 3, "inside_capture": 1}}
    r = nr.build("2026-12-13", summary, None)
    clock = nr.clock_lines(summary)
    foot = [
        "cpap firmware: unknown",
        "cpap edf rail: no clamp file",
        "cpap edf skips: no skip file",
        "",
        "Every field above is a reading or the word `unknown`. A missing input is never a 0 —",
        "a night nobody watched must not read like a night that went well.",
        "",
    ]
    assert nr.render(r).split("\n") == [
        r["line"],
        "",
        "night        2026-12-13",
        "restarts     3 (1 inside a capture)",
        f"ring_hours   {r['ring_hours']}",
        "spans        unknown",
        "held         unknown",
        "back_check   unknown",
        "sniffer      unknown",
        "coverage     unknown",
        *clock,
        *foot,
    ]
    assert r["ring_hours"] is not None
    bare = nr.render(
        {
            "line": "L",
            "cpap_firmware": "cpap firmware: unknown",
            "cpap_clamp": "cpap edf rail: no clamp file",
            "cpap_skipped": "cpap edf skips: no skip file",
        }
    ).split("\n")
    names = ("night", "restarts", "ring_hours", "spans", "held", "back_check", "sniffer", "coverage")
    assert bare == ["L", "", *(f"{n:<12} unknown" for n in names), *foot]


def test_a_version_file_with_a_broken_byte_still_gives_its_other_rows(tmp_path):
    (tmp_path / nr.as11_version.FILENAME).write_bytes(b"\xff\xfe broken\n")
    r = nr.read_night(str(tmp_path), "2026-12-13")
    assert r["cpap_firmware"] == "cpap firmware: unknown"


# ── THE CPAP SAMPLES THAT SIT AT THE RAIL ─────────────────────────────────────────────────────────────
def _clamp_line(root):
    rows = nr.render(nr.read_night(str(root), "2026-12-10")).splitlines()
    return [r for r in rows if r.startswith("cpap edf rail: ")]


def test_the_report_adds_up_the_clamped_samples_of_the_night(tmp_path):
    folder = tmp_path / "cpap-ble" / "DATALOG" / "20261210"
    assert _clamp_line(tmp_path) == ["cpap edf rail: no clamp file"]
    folder.mkdir(parents=True)
    head = "channel;clamped samples;samples\n"
    (folder / "a_BRP_CLAMP.txt").write_text(head + "flow;3;9000\npressure;0;9000\n")
    (folder / "b_BRP_CLAMP.txt").write_text(head + "flow;4;500\npressure;2;500\n")
    (folder / "b_BRP.edf").write_text("not a sidecar")
    assert _clamp_line(tmp_path) == ["cpap edf rail: 7 flow and 2 pressure sample(s) clamped"]


@pytest.mark.parametrize("body", ["flow;3", "flow;x;9000", "leak;3;9000"])
def test_a_clamp_file_with_a_strange_row_is_unknown(tmp_path, body):
    folder = tmp_path / "cpap-ble" / "DATALOG" / "20261210"
    folder.mkdir(parents=True)
    (folder / "a_BRP_CLAMP.txt").write_text("channel;clamped samples;samples\n" + body + "\n")
    assert _clamp_line(tmp_path) == ["cpap edf rail: unknown"]


def test_a_clamp_file_that_cannot_be_read_is_unknown(tmp_path):
    (tmp_path / "cpap-ble" / "DATALOG" / "20261210" / "a_BRP_CLAMP.txt").mkdir(parents=True)
    assert _clamp_line(tmp_path) == ["cpap edf rail: unknown"]


def test_the_report_reads_the_file_that_the_sink_writes(tmp_path):
    text = []
    sink = cpap_edf_writer.EdfSink(str(tmp_path / "x"), "S", flow_scale_verified=True)
    sink.clamped_flow, sink.clamped_press, sink._final = 5, 1, "a_BRP.edf"
    sink._store = lambda data, path: text.append((path, data.decode()))
    sink._write_clamp_sidecar()
    assert text[0][0] == "a_BRP_CLAMP.txt"
    assert nr.clamp_line([text[0][1]]) == "cpap edf rail: 5 flow and 1 pressure sample(s) clamped"


# ── THE CPAP BATCHES THAT THE FILE LEAVES OUT ─────────────────────────────────────────────────────────
def _skipped_line(root):
    rows = nr.render(nr.read_night(str(root), "2026-12-10")).splitlines()
    return [r for r in rows if r.startswith("cpap edf skips: ")]


def test_the_report_adds_up_the_skipped_batches_of_the_night(tmp_path):
    folder = tmp_path / "cpap-ble" / "DATALOG" / "20261210"
    assert _skipped_line(tmp_path) == ["cpap edf skips: no skip file"]
    folder.mkdir(parents=True)
    head = cpap_edf_writer.SKIPPED_HEAD
    (folder / "a_BRP_SKIPPED.txt").write_text(head + "25;2026-12-10T22:15:04Z;25;0\n50;;25;20\n")
    (folder / "b_BRP_SKIPPED.txt").write_text(head + "0;2026-12-11T02:00:00Z;0;5;unpaired;\n")
    (folder / "b_BRP_CLAMP.txt").write_text("channel;clamped samples;samples\nflow;3;9000\n")
    assert _clamp_line(tmp_path) == ["cpap edf rail: 3 flow and 0 pressure sample(s) clamped"]
    assert _skipped_line(tmp_path) == ["cpap edf skips: 3 batch(es) left out, with 50 flow and 25 pressure sample(s)"]


@pytest.mark.parametrize(
    "body", ["25;t;25", "25;t;x;0\n", "25;t;25;x\n", "", "25;t;;;hole;x\n", "25;t;;;gap;5\n", "25;t;;;hole\n"]
)
def test_a_skip_file_with_a_strange_row_or_no_row_is_unknown(tmp_path, body):
    folder = tmp_path / "cpap-ble" / "DATALOG" / "20261210"
    folder.mkdir(parents=True)
    (folder / "a_BRP_SKIPPED.txt").write_text(cpap_edf_writer.SKIPPED_HEAD + body)
    assert _skipped_line(tmp_path) == ["cpap edf skips: unknown"]


def test_a_skip_file_that_cannot_be_read_is_unknown(tmp_path):
    (tmp_path / "cpap-ble" / "DATALOG" / "20261210" / "a_BRP_SKIPPED.txt").mkdir(parents=True)
    assert _skipped_line(tmp_path) == ["cpap edf skips: unknown"]


def test_the_report_reads_the_skip_file_that_the_sink_writes(tmp_path):
    sink = cpap_edf_writer.EdfSink(str(tmp_path / "cpap-ble"), "S", flow_scale_verified=True)
    sink.on_batch({"start_time": "2026-12-10T22:15:03", "interval_ms": 40, "channels": {"PatientFlow": [0.1] * 25}})
    sink.close()
    assert _skipped_line(tmp_path) == ["cpap edf skips: 1 batch(es) left out, with 25 flow and 0 pressure sample(s)"]


def test_the_report_states_the_holes_and_the_overlaps_of_the_night(tmp_path):
    sink = cpap_edf_writer.EdfSink(str(tmp_path / "cpap-ble"), "S", flow_scale_verified=True)
    for stamp in ("22:15:03", "22:16:04", "22:16:07.500", "22:16:04"):
        both = {"PatientFlow": [0.1] * 25, "MaskPressure": [5.0] * 25}
        sink.on_batch({"start_time": f"2026-12-10T{stamp}Z", "interval_ms": 40, "channels": both})
    sink.close()
    assert _skipped_line(tmp_path) == [
        "cpap edf skips: 0 batch(es) left out, with 0 flow and 0 pressure sample(s); 2 hole(s), 62.5 s in total; "
        "1 overlap(s), 4.5 s in total"
    ]


def _audited(tmp_path, night, sensors, audits):
    """The sniffer word of `night`: `sensors` are (day, hhmmss) starts and `audits` maps a stamp to a word."""
    sniff = tmp_path / "sniffer"
    sniff.mkdir(exist_ok=True)
    folder = tmp_path / night
    folder.mkdir()
    for day, hhmmss in sensors:
        _sensor_file(folder, hhmmss, day)
    for stamp, word in audits.items():
        sniff.joinpath(f"nightly-{stamp}.pcap.verdict.txt").write_text(f"AIR AUDIT: {word}\n")
    return nr.read_night(str(tmp_path), night, str(sniff))["sniffer"]


def test_a_night_that_starts_before_midnight_takes_the_audit_of_the_NEXT_date(tmp_path):
    """The audit runs at 03:00. The one with the date of the folder ran 19 h before the first recording."""
    audits = {"20260910-0300": "FAILED", "20260911-0300": "OK", "20260912-0300": "FAILED"}
    assert _audited(tmp_path, "2026-09-10", [("2026-09-10", "223000")], audits) == "pass"


def test_a_night_that_starts_after_midnight_takes_the_audit_of_its_own_date(tmp_path):
    audits = {"20260909-0300": "FAILED", "20260910-0300": "OK", "20260911-0300": "FAILED"}
    # The second file starts after the audit: the FIRST file starts the night.
    starts = [("2026-09-10", "060000"), ("2026-09-10", "001000")]
    assert _audited(tmp_path, "2026-09-10", starts, audits) == "pass"


def test_a_folder_that_holds_two_nights_takes_the_audit_of_the_evening_one(tmp_path):
    """A strap that connects again at 00:10 files the end of one night under the date of the next one."""
    both = [("2026-09-10", "001000"), ("2026-09-10", "223000")]
    audits = {"20260910-0300": "FAILED", "20260911-0300": "OK"}
    assert _audited(tmp_path, "2026-09-10", both, audits) == "pass"
    noon = [("2026-09-20", "001000"), ("2026-09-20", "120000"), ("2026-09-20", "223000")]
    at_noon = {"20260920-0300": "FAILED", "20260920-1200": "OK", "20260921-0300": "FAILED"}
    assert _audited(tmp_path, "2026-09-20", noon, at_noon) == "pass", "12:00 itself starts the new night"
    before = [("2026-09-24", "001000"), ("2026-09-24", "115959"), ("2026-09-24", "223000")]
    at_eve = {"20260924-0300": "FAILED", "20260924-1200": "FAILED", "20260925-0300": "OK"}
    assert _audited(tmp_path, "2026-09-24", before, at_eve) == "pass", "11:59:59 is the night before"


def test_a_night_with_no_audit_before_its_noon_reads_unknown(tmp_path):
    """Neither the clean air of the night before nor that of the night after is the air of this one."""
    audits = {"20260910-0300": "OK", "20260911-2230": "OK", "20260912-0300": "OK"}
    assert _audited(tmp_path, "2026-09-10", [("2026-09-10", "223000")], audits) == "unknown"
    edges = {"20260914-2230": "OK"}
    assert _audited(tmp_path, "2026-09-14", [("2026-09-14", "223000")], edges) == "pass", "at the start itself"
    last = {"20260917-1159": "OK"}
    assert _audited(tmp_path, "2026-09-16", [("2026-09-16", "223000")], last) == "pass", "one minute before the noon"
    past = {"20260919-1200": "OK"}
    assert _audited(tmp_path, "2026-09-18", [("2026-09-18", "223000")], past) == "unknown", "the noon ends the night"


def test_a_night_with_a_morning_start_does_not_take_the_audit_of_the_next_night(tmp_path):
    """The audit of 03:00 ran before these starts, and the one of the next date belongs to the next night."""
    audits = {f"202609{day}-0300": "OK" for day in range(10, 18)}
    assert _audited(tmp_path, "2026-09-10", [("2026-09-10", "033000")], audits) == "unknown"
    assert _audited(tmp_path, "2026-09-12", [("2026-09-12", "115900")], audits) == "unknown"
    assert _audited(tmp_path, "2026-09-14", [("2026-09-14", "025000")], audits) == "pass"
    assert _audited(tmp_path, "2026-09-16", [("2026-09-16", "120000")], audits) == "pass", "12:00 starts a night"


def test_the_first_SENSOR_file_starts_the_night_and_not_a_file_of_the_host(tmp_path):
    """The daemon opens its own logs at midnight, so with them each night would start at 00:00 and a night
    that starts at 22:30 would take the audit that ran before it."""
    sniff = tmp_path / "sniffer"
    folder = tmp_path / "2026-09-10"
    word = _audited(tmp_path, "2026-09-10", [], {"20260910-0300": "FAILED", "20260911-0300": "OK"})
    assert word == "unknown", "no recording: no start, so no audit is its audit"
    folder.joinpath("Tepna_CLOCK_20260910_000004_CLOCK.txt").write_text("")
    assert nr.read_night(str(tmp_path), "2026-09-10", str(sniff))["sniffer"] == "unknown"
    _sensor_file(folder, "231500")
    _sensor_file(folder, "223000")
    _sensor_file(folder, "010000", "2026-09-09")  # a stamp of another date states no start of this night
    _sensor_file(folder, "250000")  # an hour that no clock has
    folder.joinpath("QC-SUMMARY.json").write_text("{}")
    assert nr.read_night(str(tmp_path), "2026-09-10", str(sniff))["sniffer"] == "pass"


def test_an_audit_that_runs_when_the_night_starts_is_not_the_audit_of_the_night():
    """Its window opened with no sensor recording, and the verdict does not say how much of it the night shares."""
    names = ["nightly-20261222-0300.verdict.txt"]
    assert nr._audit_of(dt.datetime(2026, 12, 22, 3, 5), names) is None
    assert nr._audit_of(dt.datetime(2026, 12, 22, 3, 0), names) == names[0]


@pytest.mark.parametrize("first", [dt.datetime(2026, 12, 21, 22, 30, 37), dt.datetime(2026, 12, 21, 22, 30, 0, 5)])
def test_the_night_ends_at_noon_to_the_microsecond(first):
    names = ["nightly-20261222-1200.verdict.txt"]
    assert nr._audit_of(first, names) is None, "the seconds of the start do not move the noon"
    assert nr._audit_of(first, ["nightly-20261222-1159.verdict.txt", *names]) == "nightly-20261222-1159.verdict.txt"


def _nights(root, *names):
    for n in names:
        (root / n).mkdir()
        (root / n / f"Tepna_HOST_{n.replace('-', '')}000000_LINK.csv").write_text("x")


def test_the_newest_folder_is_the_night_when_it_holds_a_recording(tmp_path):
    root = str(tmp_path)
    assert nr.newest_night(root) is None
    assert nr.newest_night(str(tmp_path / "absent")) is None
    _nights(tmp_path, "2026-12-20", "2026-12-21", "2026-12-22")
    (tmp_path / "sniffer").mkdir()
    (tmp_path / "2026-12-99x").mkdir()
    (tmp_path / "2026-12-29").write_text("a file, and no folder")
    assert nr.newest_night(root) == "2026-12-22", "with no recording in any folder the newest one stands"
    _sensor_file(tmp_path / "2026-12-21", "223000", "20261221")
    assert nr.newest_night(root) == "2026-12-21", "the folder that midnight opened holds the logs of the host only"
    _sensor_file(tmp_path / "2026-12-22", "001000", "20261222")
    assert nr.newest_night(root) == "2026-12-22", "a file of 00:10 is a recording of the newest folder"


def test_the_report_goes_back_ONE_day_and_no_further(tmp_path):
    """A night that recorded nothing must read as one. An older night under "last night" would hide it."""
    _nights(tmp_path, "2026-12-18", "2026-12-20", "2026-12-21")
    _sensor_file(tmp_path / "2026-12-18", "223000", "20261218")
    assert nr.newest_night(str(tmp_path)) == "2026-12-21"
    _sensor_file(tmp_path / "2026-12-20", "120000", "20261220")
    assert nr.newest_night(str(tmp_path)) == "2026-12-20", "12:00 is the first minute of an evening"
    _nights(tmp_path, "2026-12-22")
    assert nr.newest_night(str(tmp_path)) == "2026-12-22", "the folder of the day before has no recording"
    _nights(tmp_path, "2026-12-30")
    assert nr.newest_night(str(tmp_path)) == "2026-12-30", "the day before has no folder"


def test_the_end_of_an_older_night_is_not_last_night(tmp_path):
    """The strap file of 00:10 is the end of the night before. Its folder has no recording of the evening."""
    _nights(tmp_path, "2026-12-21", "2026-12-22")
    for at in ("115959", "001000"):
        _sensor_file(tmp_path / "2026-12-21", at, "20261221")
        assert nr.newest_night(str(tmp_path)) == "2026-12-22"


def test_the_day_before_is_a_calendar_day(tmp_path):
    _nights(tmp_path, "2026-12-31", "2027-01-01")
    _sensor_file(tmp_path / "2026-12-31", "223000", "20261231")
    assert nr.newest_night(str(tmp_path)) == "2026-12-31"
    _nights(tmp_path, "2027-02-31")
    assert nr.newest_night(str(tmp_path)) == "2027-02-31", "a name that is no date has no day before it"


@pytest.mark.parametrize("blocked, night", [("2026-12-22", "2026-12-21"), ("2026-12-21", "2026-12-22")])
def test_a_folder_that_cannot_be_listed_shows_no_recording(tmp_path, monkeypatch, blocked, night):
    _nights(tmp_path, "2026-12-21", "2026-12-22")
    _sensor_file(tmp_path / "2026-12-21", "223000", "20261221")
    real = nr._first_recording

    def refuse(folder, name):
        if name == blocked:
            raise PermissionError(folder)
        return real(folder, name)

    monkeypatch.setattr(nr, "_first_recording", refuse)
    assert nr.newest_night(str(tmp_path)) == night


def test_an_audit_that_did_not_look_does_not_hide_one_that_did(tmp_path):
    first = dt.datetime(2026, 12, 21, 22, 30)
    absent, bad, good = (
        "nightly-20261222-0300.absent.verdict.txt",
        "nightly-20261222-0400.pcap.verdict.txt",
        "nightly-20261222-0500.pcap.verdict.txt",
    )
    assert nr._audit_of(first, [good, bad, absent]) == bad, "a failed audit stays in front of a later good one"
    assert nr._audit_of(first, [absent, good]) == good
    later = "nightly-20261222-0600.absent.verdict.txt"
    assert nr._audit_of(first, [later, absent]) == absent, "the first one, when none of the night did look"


def test_the_command_prints_the_newest_night_and_writes_nothing(tmp_path, capsys):
    assert nr.main(["--newest", str(tmp_path)]) == 0
    assert capsys.readouterr().out == "\n"
    (tmp_path / "2026-12-21").mkdir()
    assert nr.main(["--newest", str(tmp_path)]) == 0
    assert capsys.readouterr().out == "2026-12-21\n"
    assert list((tmp_path / "2026-12-21").iterdir()) == []


def test_only_a_verdict_file_with_a_readable_start_is_an_audit(tmp_path):
    sniff = tmp_path / "sniffer"
    sniff.mkdir()
    for name in (
        "nightly-20260910-0100.pcap",
        "zz-nightly-20260910-0100.pcap.verdict.txt",
        "nightly-20260910-0100.pcap.verdict.txt.bak",
        "nightly-20260910-2560.pcap.verdict.txt",
        "nightly-20260910-0100.unverdict.txt",
        "nightly-20260910-0100.x.notaverdict.txt",
        "manual.verdict.txt",
    ):
        sniff.joinpath(name).write_text("AIR AUDIT: FAILED\n")
    assert _audited(tmp_path, "2026-09-10", [("2026-09-10", "001000")], {}) == "unknown"
    sniff.joinpath("nightly-20260910-0412.absent.verdict.txt").write_text("AIR AUDIT: FAILED\n")
    sniff.joinpath("nightly-20260910-0300.pcap.verdict.txt").write_text("AIR AUDIT: OK\n")
    got = nr.read_night(str(tmp_path), "2026-09-10", str(sniff))["sniffer"]
    assert got == "pass", "the FIRST audit after the start, in time order"
    sniff.joinpath("nightly-20260910-0200.verdict.txt").write_text("AIR AUDIT: FAILED\n")
    got = nr.read_night(str(tmp_path), "2026-09-10", str(sniff))["sniffer"]
    assert got == "fail", "a name with no part before `verdict` is an audit too"


@pytest.mark.parametrize(
    "name,shown",
    [("Polar H10", "H10"), ("Polar ", "Polar"), (" ", "unknown"), ("", "unknown"), (None, "unknown"), ("H10", "H10")],
)
def test_a_device_name_with_no_second_word_never_stops_the_report(name, shown):
    rows = [{"device": name, "meas": "ecg", "stability": {"ok": True}}]
    (line,) = nr.clock_lines({"arrival": rows})
    assert line.startswith("clock %s/ecg: " % shown)


def test_the_air_audit_is_read_as_utf8_and_a_bad_byte_does_not_stop_the_report(tmp_path, monkeypatch):
    """The keywords are read off the call: each host of this suite has a UTF-8 locale, so no value shows them."""
    name = "nightly-20260910-0300.pcap.verdict.txt"
    sniff = tmp_path / "sniffer"
    sniff.mkdir()
    assert _audited(tmp_path, "2026-09-10", [("2026-09-10", "001000")], {}) == "unknown"
    sniff.joinpath(name).write_bytes(b"\xff\xfe\nAIR AUDIT: FAILED\n")
    seen = []
    real = open

    def spy(path, *a, **k):
        if str(path).endswith(name):
            seen.append((a, k))
        return real(path, *a, **k)

    monkeypatch.setattr("builtins.open", spy)
    assert nr.read_night(str(tmp_path), "2026-09-10", str(sniff))["sniffer"] == "fail"
    assert seen == [((), {"encoding": "utf-8", "errors": "replace"})]
