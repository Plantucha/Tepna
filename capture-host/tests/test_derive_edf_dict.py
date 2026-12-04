# tepna-capture — tests/test_derive_edf_dict.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`tools/derive_edf_dict.py` — the dictionary's only author.

⚠️ The fixtures here are written by `cpap_edf.write_edf`, the real writer, not by hand-assembled
bytes. A hand-built EDF could disagree with the format in exactly the way the generator exists to
detect, and the test would pass anyway. Building with the shipped writer means a fixture cannot be
more wrong than the code under test.

The behaviour that matters most is the REFUSAL: two declaration variants must raise rather than pick
a winner, because a majority vote turns a conditional layout into a wrong constant that every later
test agrees with.
"""

import ast
import os
import sys

import pytest

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(_HERE))
sys.path.insert(0, os.path.join(os.path.dirname(_HERE), "tools"))

import cpap_edf  # noqa: E402
import derive_edf_dict as d  # noqa: E402


def _card(tmp_path, files):
    """Build a card tree. `files` is {day: [(name, raw_bytes)]}."""
    root = tmp_path / "card"
    for day, entries in files.items():
        dd = root / "DATALOG" / day
        dd.mkdir(parents=True, exist_ok=True)
        for name, raw in entries:
            (dd / name).write_bytes(raw)
    root.mkdir(parents=True, exist_ok=True)
    return str(root)


def _sa2(seconds=60, serial="S"):
    return cpap_edf.write_edf(
        cpap_edf.build_sa2([(i, 97, 64) for i in range(seconds)], (2026, 8, 30, 23, 0, 0), serial)
    )


def _brp(records=1):
    n = records * 60 * 25
    return cpap_edf.write_edf(cpap_edf.build_brp([0.1] * n, [8.0] * n, (2026, 8, 30, 23, 0, 0), "S"))


def test_a_single_declaration_set_is_a_contract(tmp_path):
    root = _card(tmp_path, {"20260830": [("20260830_230000_SA2.edf", _sa2()), ("20260830_230100_SA2.edf", _sa2())]})
    found = d.survey(root)
    assert set(found) == {"SA2"}
    assert found["SA2"]["files"] == 2
    assert found["SA2"]["records"] == 2
    assert found["SA2"]["rec"] == "60.00"
    assert [s[0] for s in found["SA2"]["decl"]] == ["Pulse.1s", "SpO2.1s", "Crc16"]


def test_two_variants_REFUSE_rather_than_vote(tmp_path):
    """The whole point. A majority pick would make a conditional layout into a wrong constant."""
    odd = bytearray(_sa2())
    off = 256 + 16 * 3 + 80 * 3  # first signal's `unit` field
    odd[off : off + 8] = b"bpm2    "
    root = _card(
        tmp_path,
        {
            "20260830": [
                ("20260830_230000_SA2.edf", _sa2()),
                ("20260830_230100_SA2.edf", _sa2()),
                ("20260830_230200_SA2.edf", bytes(odd)),
            ]
        },
    )
    with pytest.raises(SystemExit) as e:
        d.survey(root)
    assert "declaration sets" in str(e.value)
    assert "conditional" in str(e.value)


def test_an_empty_card_is_refused_not_silently_empty(tmp_path):
    root = str(tmp_path / "nothing")
    os.makedirs(root, exist_ok=True)
    with pytest.raises(SystemExit, match="no EDF files"):
        d.survey(root)


def test_an_unreadable_file_is_counted_not_fatal(tmp_path):
    root = _card(
        tmp_path, {"20260830": [("20260830_230000_SA2.edf", _sa2()), ("20260830_230100_SA2.edf", b"too short")]}
    )
    found = d.survey(root)
    assert found["SA2"]["files"] == 1 and found["SA2"]["unreadable"] == 1


@pytest.mark.parametrize("raw", [b"", b"\x00" * 100, b"X" * 256, b"0" * 300])
def test_read_header_returns_None_on_anything_malformed(tmp_path, raw):
    p = tmp_path / "x.edf"
    p.write_bytes(raw)
    fields, rec, decl, n = d.read_header(str(p))
    assert decl is None and n == 0


def test_header_constants_and_variables_are_separated(tmp_path):
    """Fields identical everywhere become the table; fields that differ are NAMED, never guessed."""
    root = _card(
        tmp_path,
        {
            "20260830": [
                ("20260830_230000_SA2.edf", _sa2(serial="AAA")),
                ("20260830_230100_SA2.edf", _sa2(serial="BBB")),
            ]
        },
    )
    found = d.survey(root)
    assert found["SA2"]["header_const"]["reserved"] == "EDF"
    assert "recording" in found["SA2"]["header_varies"]  # the serial differs
    assert "recording" not in found["SA2"]["header_const"]


def test_render_round_trips_into_importable_python(tmp_path):
    # two serials so the rendered module also carries the header_varies branch — a generated file
    # that silently omits "these fields differ" is the one a later reader would trust wrongly.
    root = _card(
        tmp_path,
        {
            "20260830": [
                ("20260830_230000_SA2.edf", _sa2(serial="AAA")),
                ("20260830_230100_SA2.edf", _sa2(serial="BBB")),
            ]
        },
    )
    text = d.render(d.survey(root), root)
    ns = {}
    exec(compile(text, "generated", "exec"), ns)  # noqa: S102 — the point is that it runs
    assert ns["TYPES"]["SA2"]["record_seconds"] == "60.00"
    assert ns["TYPES"]["SA2"]["variants"] == 1
    assert "recording" in ns["TYPES"]["SA2"]["header_varies"]
    assert "reserved" in ns["TYPES"]["SA2"]["header_const"]
    assert "unreadable" not in ns["TYPES"]["SA2"], "a clean type carries no unreadable key"


def test_report_prints_the_thin_and_varying_notes(tmp_path, capsys):
    root = _card(
        tmp_path,
        {
            "20260830": [
                ("20260830_230000_SA2.edf", _sa2(serial="AAA")),
                ("20260830_230100_SA2.edf", _sa2(serial="BBB")),
            ]
        },
    )
    d.report(d.survey(root))
    out = capsys.readouterr().out
    assert "THIN" in out, "two files and two records is not a contract and must say so"
    assert "header fields that VARY" in out and "recording" in out


def test_main_emit_then_check_is_clean_and_a_stale_file_fails(tmp_path, capsys, monkeypatch):
    root = _card(tmp_path, {"20260830": [("20260830_230000_SA2.edf", _sa2())]})
    out = tmp_path / "gen.py"
    monkeypatch.setattr(sys, "argv", ["x", root, "--emit", str(out)])
    assert d.main() == 0
    monkeypatch.setattr(sys, "argv", ["x", root, "--check", str(out)])
    assert d.main() == 0
    assert "is current" in capsys.readouterr().out
    out.write_text("stale\n", encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["x", root, "--check", str(out)])
    assert d.main() == 1
    assert "STALE" in capsys.readouterr().out


def test_check_against_a_missing_file_is_stale_not_a_crash(tmp_path, monkeypatch):
    root = _card(tmp_path, {"20260830": [("20260830_230000_SA2.edf", _sa2())]})
    monkeypatch.setattr(sys, "argv", ["x", root, "--check", str(tmp_path / "absent.py")])
    assert d.main() == 1


def test_a_root_STR_is_picked_up_from_the_card_root(tmp_path):
    """STR.edf sits at the card root, not under DATALOG — a glob that misses it loses the type."""
    root = _card(tmp_path, {"20260830": [("20260830_230000_SA2.edf", _sa2())]})
    open(os.path.join(root, "STR.edf"), "wb").write(_brp())  # shape is irrelevant; placement is not
    found = d.survey(root)
    assert "STR" in found and found["STR"]["files"] == 1


def test_a_type_with_inconsistent_record_duration_is_refused(tmp_path):
    a = _sa2()
    b = bytearray(_sa2())
    b[244:252] = b"30.00   "
    root = _card(tmp_path, {"20260830": [("20260830_230000_SA2.edf", a), ("20260830_230100_SA2.edf", bytes(b))]})
    with pytest.raises(SystemExit, match="record duration is not constant"):
        d.survey(root)


def test_a_truncated_signal_block_is_refused(tmp_path):
    """A file whose header claims more signals than it carries must not yield a partial declaration."""
    raw = bytearray(_sa2())
    p = tmp_path / "cut.edf"
    p.write_bytes(bytes(raw[: 256 + 100]))  # main header, then a stub of the signal block
    fields, rec, decl, n = d.read_header(str(p))
    assert decl is None and n == 0


# ── Tern batch 25, unit C2 (D-1) ───────────────────────────────────────────────────────────────────
# The generator counted an unreadable file and did not emit the count. A type with no readable file
# vanished from the table, and the tool exited 0.


def test_a_type_whose_every_file_is_unreadable_is_refused_not_dropped(tmp_path):
    root = _card(
        tmp_path,
        {
            "20260830": [
                ("20260830_230000_SA2.edf", _sa2()),
                ("20260830_230000_BRP.edf", b"too short"),
                ("20260830_230100_BRP.edf", b"0" * 300),
            ]
        },
    )
    with pytest.raises(SystemExit) as exc:
        d.survey(root)
    msg = str(exc.value)
    assert "BRP: all 2 files are unreadable" in msg
    assert "SA2" not in msg, "the readable type is no problem"


def test_an_unreadable_count_reaches_the_rendered_module(tmp_path):
    root = _card(
        tmp_path,
        {
            "20260830": [
                ("20260830_230000_SA2.edf", _sa2()),
                ("20260830_230100_SA2.edf", b"too short"),
                ("20260830_230200_SA2.edf", b"X" * 256),
            ]
        },
    )
    text = d.render(d.survey(root), root)
    ns = {}
    exec(compile(text, "generated", "exec"), ns)  # noqa: S102 — the point is that it runs
    assert ns["TYPES"]["SA2"]["unreadable"] == 2
    assert ns["TYPES"]["SA2"]["files"] == 1


# ── `--check` compares the DATA, not the bytes (row 2026-12-02-derive-edf-dict-check-…) ─────────────
#
# `render` writes single-quoted reprs and two keys on one line. #3196 ran `ruff format` over the
# checked-in module, so it now has double quotes and one key per line. A byte compare then read STALE
# for every card, also for a card holding exactly this data, and nothing could make it pass. A
# tripwire that cannot pass gives no information, so the compare reads the values.


def _emit(tmp_path, monkeypatch, card):
    """Emit the module this card yields, and hand back its path with the text."""
    out = tmp_path / "gen.py"
    monkeypatch.setattr(sys, "argv", ["x", card, "--emit", str(out)])
    assert d.main() == 0
    return out, out.read_text(encoding="utf-8")


def test_a_reformatted_module_is_current_because_the_compare_reads_values(tmp_path, capsys, monkeypatch):
    """`ast.unparse` rewrites every quote and drops every comment, which is what a formatter does to
    this file. The bytes differ on nearly every line, and the data is the same card. This is the
    plant the defect needs: under a byte compare the same file reads STALE."""
    root = _card(tmp_path, {"20260830": [("20260830_230000_SA2.edf", _sa2())]})
    out, text = _emit(tmp_path, monkeypatch, root)
    formatted = ast.unparse(ast.parse(text)) + "\n"
    assert formatted != text, "the plant must change the bytes, or it proves nothing"
    out.write_text(formatted, encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["x", root, "--check", str(out)])
    assert d.main() == 0
    assert "is current" in capsys.readouterr().out


def test_a_module_whose_count_lags_the_card_names_the_field_that_differs(tmp_path, capsys, monkeypatch):
    """The 2026-12-02 card drifted in `files` and `records` only. A bare STALE sends a reader to a
    diff of the whole table, so the line names the field with both values."""
    root = _card(tmp_path, {"20260830": [("20260830_230000_SA2.edf", _sa2())]})
    out, text = _emit(tmp_path, monkeypatch, root)
    out.write_text(text.replace('"files": 1,', '"files": 294,'), encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["x", root, "--check", str(out)])
    assert d.main() == 1
    printed = capsys.readouterr().out
    assert "SA2.files: card 1, module 294" in printed, printed


def test_a_module_that_declares_no_readable_table_is_stale_and_says_so(tmp_path, capsys, monkeypatch):
    """Two ways to be unreadable: the text does not parse, and the table holds a call. Both are the
    same answer — the compare could not read a table — and neither may raise out of the tool."""
    root = _card(tmp_path, {"20260830": [("20260830_230000_SA2.edf", _sa2())]})
    out = tmp_path / "gen.py"
    for body in ("def (\n", 'SOURCE_CARD = "c"\nTYPES = {"SA2": {"files": len([])}}\n'):
        out.write_text(body, encoding="utf-8")
        monkeypatch.setattr(sys, "argv", ["x", root, "--check", str(out)])
        assert d.main() == 1
        assert "declares no readable table" in capsys.readouterr().out


def test_module_values_reads_the_two_names_and_nothing_else():
    """A generated module holds only these two names. Anything else in the file is not the contract,
    and an assignment that is not one plain name must not reach `literal_eval`."""
    text = 'import os\nA = B = 1\nD["k"] = 2\nOTHER = 3\nSOURCE_CARD = "c"\nTYPES = {"SA2": {}}\n'
    assert d.module_values(text) == {"SOURCE_CARD": "c", "TYPES": {"SA2": {}}}
    assert d.module_values("") == {}


def test_differences_names_the_card_the_absent_types_and_the_fields():
    """Each arm says which side holds what. `differences` is what the tool prints, so a reader of the
    output never has to guess whether the card or the module is the one that moved."""
    want = {"SOURCE_CARD": "cardA", "TYPES": {"SA2": {"files": 2}, "BRP": {"files": 9}}}
    have = {"SOURCE_CARD": "cardB", "TYPES": {"SA2": {"files": 3, "records": 7}, "PLD": {}}}
    assert d.differences(want, have) == [
        "SOURCE_CARD: card 'cardA', module 'cardB'",
        "BRP: on the card, absent from the module",
        "PLD: in the module, absent from the card",
        "SA2.files: card 2, module 3",
        "SA2.records: card None, module 7",
    ]
    assert d.differences(want, want) == [], "a card that matches its module reports nothing"


def test_the_shipped_dictionary_is_readable_by_the_value_compare():
    """The checked-in module is the one `ruff format` rewrote. The compare must read IT, not only
    what `render` writes, or the repair holds for a file nobody ships. The imported module is the
    truth here: an `ast` read that disagrees with it would make `--check` lie in the other direction."""
    from _srcscan import module_source  # never a raw read of a mutatable module (test_mutation_hygiene)

    import cpap_edf_dict

    vals = d.module_values(module_source("cpap_edf_dict.py"))
    assert set(vals) == {"SOURCE_CARD", "TYPES"}
    assert vals["SOURCE_CARD"] == cpap_edf_dict.SOURCE_CARD
    assert vals["TYPES"] == cpap_edf_dict.TYPES
    assert len(vals["TYPES"]) == 6, "the card declares 6 types; a read that loses one must fail here"
