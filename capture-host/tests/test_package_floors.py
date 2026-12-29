# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The updater of the box names the packages that are below their floor in requirements.txt.

`tepna-update.sh` merges code and installs no package. Two packages stayed below their floor for weeks
and nothing on the box said so (board #25616, conditions in #25641)."""

import logging
import subprocess
import sys
from pathlib import Path

import alerts
import devfloors as D
import pytest
from tests import test_vigil_update as _tvu

box = _tvu.box
_run = _tvu._run

HERE = Path(__file__).resolve().parent.parent
BELOW = "runtime-floors=BELOW aa>=2,bb>=3 aa 1 (needs >=2), bb absent (needs >=3)"
DETAIL = "aa 1 (needs >=2), bb absent (needs >=3)"
# Not the verb "compare": `find_unwired` reads bare names in shell text, and a tool here has that name.
NOT_COMPARED = "packages NOT COMPARED with requirements.txt"


# ── devfloors.py --runtime ────────────────────────────────────────────────────────────────────────


def _have(**kw):
    return lambda name: kw.get(name)


def test_each_met_floor_gives_one_met_line_with_its_count():
    assert D.runtime_lines("aa>=2\nbb==3\n", _have(aa="2.1", bb="3")) == ["runtime-floors=MET 2 floor(s)"]


def test_below_off_the_pin_and_absent_each_count_as_short():
    lines = D.runtime_lines("zz>=2\nbb==3\ncc>=1\nok>=1\n", _have(zz="1.9", bb="4", ok="1"))
    assert lines == [
        "runtime-floors=BELOW bb==3,cc>=1,zz>=2 zz 1.9 (needs >=2), bb 4 (needs ==3), cc absent (needs >=1)"
    ]


def test_the_key_holds_the_floors_and_not_the_installed_versions():
    """One alert covers one set: an install that is still too low is the same set."""
    a = D.runtime_lines("aa>=3\n", _have(aa="1"))[0].split(" ")[1]
    b = D.runtime_lines("aa>=3\n", _have(aa="2"))[0].split(" ")[1]
    c = D.runtime_lines("aa>=4\n", _have(aa="2"))[0].split(" ")[1]
    assert a == b == "aa>=3" and c == "aa>=4"


def test_a_floor_that_nobody_can_compare_is_never_met():
    lines = D.runtime_lines("aa>=2\nbb>=1\n", _have(aa="weird", bb="1"))
    assert lines == ["runtime-floors=NOT_COMPARED aa weird (needs >=2)"]


def test_a_short_package_and_an_unknown_one_each_get_their_line():
    lines = D.runtime_lines("aa>=2\nbb>=1\n???\n", _have(aa="weird", bb="0.5"))
    assert lines[0] == "runtime-floors=BELOW bb>=1 bb 0.5 (needs >=1)"
    assert lines[1].startswith("runtime-floors=NOT_COMPARED aa weird (needs >=2); ") and "???" in lines[1]
    assert len(lines) == 2


def test_a_file_with_no_floor_compares_nothing():
    assert D.runtime_lines("# only a comment\n") == ["runtime-floors=NOT_COMPARED requirements.txt declares no floor"]


def test_a_requirements_file_that_does_not_read_is_not_compared(tmp_path, capsys):
    assert D.runtime_main(str(tmp_path / "requirements.txt")) == 0
    out = capsys.readouterr().out
    assert out == "runtime-floors=NOT_COMPARED requirements.txt could not be read: No such file or directory\n"


def test_the_runtime_answer_reads_utf_8_and_prints_each_line(tmp_path, monkeypatch, capsys):
    p = tmp_path / "requirements.txt"
    p.write_bytes("# § a comment\naa>=2\n".encode())
    seen = []
    monkeypatch.setattr(D, "runtime_lines", lambda text: seen.append(text) or ["one", "two"])
    # A host whose locale is ASCII: no encoding, and `None`, both mean the locale.
    monkeypatch.setattr(D, "open", lambda f, encoding=None: open(f, encoding=encoding or "ascii"), raising=False)
    assert D.runtime_main(str(p)) == 0
    assert seen == ["# § a comment\naa>=2\n"] and capsys.readouterr().out == "one\ntwo\n"


def test_the_runtime_flag_reads_the_file_beside_the_module(monkeypatch):
    got = []
    monkeypatch.setattr(D, "runtime_main", lambda path: got.append(path) or 0)
    assert D.main(["--runtime"]) == 0
    assert got == [str(HERE / "requirements.txt")]


def test_the_script_itself_answers_in_the_form_that_the_updater_reads():
    r = subprocess.run([sys.executable, str(HERE / "devfloors.py"), "--runtime"], capture_output=True, text=True)
    assert r.returncode == 0 and r.stdout
    assert all(ln.startswith(("runtime-floors=MET ", "runtime-floors=BELOW ", "runtime-floors=NOT_COMPARED "))
               for ln in r.stdout.splitlines())  # fmt: skip


# ── alerts.py package-floors ──────────────────────────────────────────────────────────────────────


def _cfg(tmp_path, text="alerts:\n  enabled: true\n  webhook_url: https://hook.invalid/topic\n"):
    p = tmp_path / "config.yaml"
    p.write_text(text)
    return str(p)


def _post(sent, ok=True):
    async def post(url, payload, headers=None):
        sent.append((url, payload["title"], payload["message"]))
        return ok

    return post


def test_the_alert_names_the_packages_and_says_that_nothing_was_installed(tmp_path):
    sent = []
    assert alerts.package_floors_main(["package-floors", _cfg(tmp_path), DETAIL], _post(sent)) == 0
    assert sent == [
        (
            "https://hook.invalid/",
            "Tepna: packages below their floor",
            f"The box runs packages that requirements.txt does not accept: {DETAIL}. "
            "The box update installs no package. Read journalctl -u tepna-update for the install command.",
        )
    ]


def test_a_failed_send_and_a_box_with_no_alerting_are_not_a_delivery(tmp_path):
    sent = []
    argv = ["package-floors", _cfg(tmp_path), DETAIL]
    assert alerts.package_floors_main(argv, _post(sent, ok=False)) == 5 and len(sent) == 1
    off = _cfg(tmp_path, "alerts:\n  enabled: false\n  webhook_url: https://hook.invalid/topic\n")
    assert alerts.package_floors_main(["package-floors", off, DETAIL], _post(sent)) == 4
    assert alerts.package_floors_main(["package-floors", str(tmp_path / "none.yaml"), DETAIL], _post(sent)) == 4
    assert len(sent) == 1


@pytest.mark.parametrize(
    ("text", "said"),
    [
        ("alerts: [", "does not read"),
        ("- a list\n", "holds list, not a mapping"),
        ("alerts: 'on'\n", "holds an alerts block of str, not a mapping"),
    ],
)
def test_a_config_that_does_not_read_refuses_and_names_the_caller(tmp_path, caplog, text, said):
    path = _cfg(tmp_path, text)
    with caplog.at_level(logging.WARNING):
        assert alerts.package_floors_main(["package-floors", path, DETAIL], _post([])) == 3
    assert len(caplog.messages) == 1
    assert caplog.messages[0].startswith(f"alerts: the package-floors config at {path} ") and said in caplog.messages[0]


@pytest.mark.parametrize(
    "argv", [["package-floors"], ["package-floors", "c", " "], ["package-floors", "c", "d", "e"], ["other", "c", "d"]]
)
def test_bad_arguments_give_the_usage_line(argv, caplog):
    with caplog.at_level(logging.WARNING):
        assert alerts.package_floors_main(argv, _post([])) == 2
    assert caplog.messages == ["alerts: usage: package-floors <config> <detail>"]


def test_the_script_entry_sends_each_command_to_its_own_function(tmp_path, caplog):
    sent = []
    cfg = _cfg(tmp_path)
    assert alerts.script_main(["package-floors", cfg, DETAIL], _post(sent)) == 0
    assert alerts.script_main(["update-streak", cfg, "back", "0", "0"], _post(sent)) == 0
    assert [t for _u, t, _m in sent] == ["Tepna: packages below their floor", "Tepna: box update recovered"]
    with caplog.at_level(logging.WARNING):
        assert alerts.script_main([]) == 2
    assert "usage: update-streak" in caplog.messages[0]


# ── tepna-update.sh ───────────────────────────────────────────────────────────────────────────────


def _lines(p):
    return p.read_text().splitlines() if p.exists() else []


def _alert_details(box):
    """The arguments of each package-floor alert, after the config path."""
    want = f"package-floors {box['alert_cfg']} "
    return [ln.split(want, 1)[1] for ln in _lines(box["alert_calls"]) if want in ln]


def test_a_box_that_is_below_a_floor_says_so_with_no_new_merge(box):
    """Condition 1: no merge brings this alert, because the merge that moved the floor is weeks old."""
    r = _run(box, FAKE_FLOORS=BELOW)
    assert r.returncode == 0
    assert f"packages below requirements.txt: {DETAIL}." in r.stderr
    assert f"{box['alert_py']} -m pip install -r {HERE}/requirements.txt, then restart the daemon" in r.stderr
    assert _alert_details(box) == [DETAIL]
    assert box["floors_mark"].read_text() == "aa>=2,bb>=3\n"
    assert not Path(f"{box['floors_mark']}.new").exists()


def test_one_set_gives_one_alert_and_a_log_line_on_each_tick(box):
    _run(box, FAKE_FLOORS=BELOW)
    r = _run(box, FAKE_FLOORS=BELOW.replace("aa 1 ", "aa 1.5 "))
    assert "aa 1.5 (needs >=2)" in r.stderr and len(_alert_details(box)) == 1
    _run(box, FAKE_FLOORS="runtime-floors=BELOW bb>=3 bb absent (needs >=3)")
    assert _alert_details(box) == [DETAIL, "bb absent (needs >=3)"]


def test_a_met_answer_clears_the_latch_and_the_next_shortage_alerts_again(box):
    _run(box, FAKE_FLOORS=BELOW)
    r = _run(box)
    assert "requirements.txt" not in r.stderr and not box["floors_mark"].exists()
    _run(box, FAKE_FLOORS=BELOW)
    assert len(_alert_details(box)) == 2


@pytest.mark.parametrize("rc", ["5", "3", "2"])
def test_a_send_that_fails_leaves_no_latch_and_tries_again(box, rc):
    r = _run(box, FAKE_FLOORS=BELOW, FAKE_ALERT_EXIT=rc)
    assert r.returncode == 0 and f"could not send the package-floor alert (exit {rc})" in r.stderr
    assert list(box["fails"].parent.glob("update-fails*")) == []
    _run(box, FAKE_FLOORS=BELOW)
    assert len(_alert_details(box)) == 2 and box["floors_mark"].exists()


def test_a_box_with_no_alerting_gets_the_log_line_and_no_latch(box):
    r = _run(box, FAKE_FLOORS=BELOW, FAKE_ALERT_EXIT="4")
    assert DETAIL in r.stderr and "could not send" not in r.stderr
    assert list(box["fails"].parent.glob("update-fails*")) == []


def test_no_place_for_the_latch_means_no_alert(box):
    """Without a latch each hourly tick would send the same alert, all night."""
    Path(f"{box['floors_mark']}.new").mkdir()
    r = _run(box, FAKE_FLOORS=BELOW)
    assert r.returncode == 0 and "this run sends no alert" in r.stderr and DETAIL in r.stderr
    assert _alert_details(box) == []


def test_the_shortage_never_changes_the_exit_code_or_the_restart(box):
    """Condition 3. The failed run keeps its own code, and a good run restarts as before."""
    _tvu._advance(box)
    _tvu._write_status(box["status"], {})
    r = _run(box, FAKE_FLOORS=BELOW)
    assert r.returncode == 0, r.stderr
    assert box["called"].exists(), "the restart of the merge still ran"
    r = _run(box, FAKE_FLOORS=BELOW, TEPNA_REPO_DIR=str(box["repo"]) + "-absent")
    assert r.returncode == 1


@pytest.mark.parametrize(
    ("env", "why"),
    [
        ({"FAKE_FLOORS": ""}, "the answer does not parse"),
        ({"FAKE_FLOORS": "Traceback"}, "the answer does not parse"),
        ({"FAKE_FLOORS": "runtime-floors=BELOW aa>=2"}, "the answer does not parse"),
        ({"FAKE_FLOORS": "runtime-floors=MET 1 floor(s)\\nnoise"}, "the answer does not parse"),
        ({"FAKE_FLOORS": BELOW + "\\nnoise"}, "the answer does not parse"),
        ({"FAKE_FLOORS": BELOW, "FAKE_FLOORS_EXIT": "1"}, "devfloors.py ended with exit 1"),
        ({"FAKE_FLOORS": BELOW, "FAKE_FLOORS_EXIT": "124"}, "no answer in 20 s"),
        ({"FAKE_FLOORS": BELOW, "FAKE_FLOORS_EXIT": "137"}, "no answer in 20 s"),
        ({"TEPNA_PYTHON": "/nonexistent/python"}, "cannot run /nonexistent/python"),
        ({"FAKE_FLOORS": "runtime-floors=NOT_COMPARED aa weird (needs >=2)"}, "aa weird (needs >=2)"),
    ],
)
def test_no_answer_gives_not_compared_and_keeps_the_latch(box, env, why):
    """Condition 4. No answer is no evidence that somebody installed the packages."""
    box["floors_mark"].write_text("aa>=2\n")
    r = _run(box, **env)
    assert r.returncode == 0 and r.stderr.count(NOT_COMPARED) == 1
    assert f"{NOT_COMPARED} — {why}\n" in r.stderr
    assert _alert_details(box) == [] and box["floors_mark"].read_text() == "aa>=2\n"


def test_a_shortage_beside_an_unknown_package_gives_both_lines(box):
    r = _run(box, FAKE_FLOORS=BELOW + "\\nruntime-floors=NOT_COMPARED cc weird (needs >=1)")
    assert f"{NOT_COMPARED} — cc weird (needs >=1)\n" in r.stderr and _alert_details(box) == [DETAIL]


def test_the_question_and_the_alert_each_have_a_time_limit():
    src = (HERE / "tepna-update.sh").read_text(encoding="utf-8")
    assert 'timeout -k 5 20 "$ALERT_PY" "$ALERT_DIR/devfloors.py" --runtime </dev/null' in src
    assert (
        'timeout -k 5 30 "$ALERT_PY" "$ALERT_DIR/alerts.py" package-floors "$ALERT_CONFIG" "$detail" </dev/null' in src
    )


def test_the_two_minute_tick_and_a_run_without_the_lock_ask_nothing(box):
    r = _run(box, "--pending-only", FAKE_FLOORS=BELOW)
    assert r.returncode == 0 and r.stderr == "" and _lines(box["floor_calls"]) == []
    with open(box["lock"], "w") as held:
        _tvu.fcntl.flock(held, _tvu.fcntl.LOCK_EX)
        _run(box, FAKE_FLOORS=BELOW)
    assert _lines(box["floor_calls"]) == []
    _run(box, "--no-restart", FAKE_FLOORS=BELOW)
    assert _lines(box["floor_calls"]) == [f"{HERE}/devfloors.py --runtime"]


def test_a_failed_run_asks_the_question_too(box):
    r = _run(box, FAKE_FLOORS=BELOW, TEPNA_REPO_DIR=str(box["repo"]) + "-absent")
    assert r.returncode == 1 and _alert_details(box) == [DETAIL]
    assert box["fails"].read_text().split()[0] == "1", "the streak still reads the exit status of the run"


def test_no_fault_of_the_check_reaches_the_exit_status():
    """An unset variable ends a shell under `set -u`. The subshell takes that end, not the updater."""
    src = (HERE / "tepna-update.sh").read_text(encoding="utf-8")
    assert "\ntrap '_streak_finish; ( _floors_check ) || true' EXIT\n" in src


def test_the_updater_holds_no_install_command_that_it_runs():
    """The updater installs nothing: `pip` is in one string of the script, and one message prints it."""
    code = [
        ln.strip()
        for ln in (HERE / "tepna-update.sh").read_text(encoding="utf-8").splitlines()
        if not ln.lstrip().startswith("#")
    ]
    assert [ln for ln in code if "pip " in ln] == ['local by_hand="$ALERT_PY -m pip install"']
    used = [ln for ln in code if "by_hand}" in ln or "$by_hand" in ln]
    assert len(used) == 1 and used[0].startswith('warn "')
