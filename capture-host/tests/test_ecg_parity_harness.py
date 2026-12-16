# tepna-capture — tests/test_ecg_parity_harness.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# tests/ecg_parity_harness.py mirrors the ECG consumer's fs inference, and that consumer starts from
# fs=130. So a file with no ms step "infers" 130 Hz, which is the one answer the harness exists to
# prove. These tests pin that the harness tells a measured 130 Hz from the default.
from tests import ecg_parity_harness as h

HEAD = "Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]\n"


def _file(tmp_path, rows):
    p = tmp_path / "x_ECG.txt"
    p.write_text(HEAD + "".join(f"2026-06-25T21:53:00.000;{i};{ms};100\n" for i, ms in enumerate(rows)))
    return str(p)


def test_a_header_only_file_refuses_and_never_reports_130(tmp_path, capsys):
    path = _file(tmp_path, [])
    got = h.consumer_infer(path)
    assert got["n"] == 0 and got["fs"] == 130 and got["fs_inferred"] is False
    assert h.run_psl(path) == 2
    out = capsys.readouterr().out
    assert "REFUSED: the file holds no data row" in out and "inferred: fs=" not in out


def test_rows_with_no_ms_step_refuse_as_the_default(tmp_path, capsys):
    path = _file(tmp_path, ["0.0"] * 5)
    assert h.consumer_infer(path)["fs_inferred"] is False
    assert h.run_psl(path) == 2
    assert "5 row(s) but no ms step, so fs=130 is the consumer's default" in capsys.readouterr().out


def test_a_real_step_still_reports_its_fs(tmp_path, capsys):
    path = _file(tmp_path, [f"{i * 1000 / 130:.3f}" for i in range(20)])
    got = h.consumer_infer(path)
    assert got["fs_inferred"] is True and got["fs"] == 130
    assert h.run_psl(path) == 0
    assert "consumer inferred: fs=130" in capsys.readouterr().out


def test_the_synthetic_mode_passes_on_a_measured_step(capsys):
    assert h.run_synthetic() == 0
    assert "PASS: consumer recovers fs=130" in capsys.readouterr().out


def test_the_synthetic_mode_fails_when_the_130_is_only_the_default(monkeypatch, capsys):
    """Each ms value 0.0 used to print PASS: fs stayed at the consumer's starting 130."""
    monkeypatch.setattr(
        h, "consumer_infer", lambda path: {"fs": 130, "ms_step": None, "gaps": [], "n": 260, "fs_inferred": False}
    )
    assert h.run_synthetic() == 1
    out = capsys.readouterr().out
    assert "PASS" not in out and "fs=130 is the consumer's default, not a measurement" in out
