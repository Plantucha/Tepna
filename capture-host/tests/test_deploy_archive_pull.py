# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""deploy/archive-pull.sh — the second-disk mitigation must actually mitigate.

This script is the fix for the single-copy risk (every night on one disk), so its own failure
modes are the ones that matter most: silently archiving nothing, deleting what it should keep,
or truncating its log exactly when the pull fails. Each test here pins one of those, by running
the REAL script against a local fixture tree (TEPNA_ARCHIVE_SRC) — rsync local-to-local exercises
the same flags as pull-over-ssh.
"""

import os
import pathlib
import stat
import subprocess

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "deploy" / "archive-pull.sh"


def _run(src: pathlib.Path, dest: pathlib.Path, log: pathlib.Path) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env["TEPNA_ARCHIVE_SRC"] = str(src) + "/"
    env["TEPNA_ARCHIVE_DEST"] = str(dest)
    env["TEPNA_ARCHIVE_LOG"] = str(log)
    env["TEPNA_ARCHIVE_NOTES"] = str(log.parent / "private")
    return subprocess.run(["bash", str(SCRIPT)], env=env, capture_output=True, text=True, timeout=60)


def test_pulls_files_and_excludes_inflight(tmp_path):
    src = tmp_path / "src"
    (src / "2026-08-25").mkdir(parents=True)
    (src / "2026-08-25" / "night.edf").write_bytes(b"x" * 100)
    (src / "2026-08-25" / "growing.edf.part").write_bytes(b"y" * 50)
    dest = tmp_path / "dest"
    log = tmp_path / "pull.log"

    proc = _run(src, dest, log)

    assert proc.returncode == 0, proc.stderr
    assert (dest / "2026-08-25" / "night.edf").read_bytes() == b"x" * 100
    # In-flight captures must NOT be archived — a torn tail archived as final is worse than absent.
    assert not (dest / "2026-08-25" / "growing.edf.part").exists()


def test_never_deletes_from_the_archive(tmp_path):
    """An archive that mirrors deletions is a replica. A file that exists only in the dest
    (an upstream night later removed) must survive every subsequent pull."""
    src = tmp_path / "src"
    src.mkdir()
    (src / "current.edf").write_bytes(b"a")
    dest = tmp_path / "dest"
    dest.mkdir()
    (dest / "only-in-archive.edf").write_bytes(b"precious")
    log = tmp_path / "pull.log"

    proc = _run(src, dest, log)

    assert proc.returncode == 0, proc.stderr
    assert (dest / "only-in-archive.edf").read_bytes() == b"precious"
    # Belt and braces: the flag must not appear on any EXECUTABLE line. (Comment lines are excluded —
    # the header's "No --delete, EVER" prose tripped the naive substring check on this test's first
    # run: a grep proves occurrence, not reference.)
    code_lines = [ln for ln in SCRIPT.read_text().splitlines() if not ln.lstrip().startswith("#")]
    assert not any("--delete" in ln for ln in code_lines)


def test_failed_pull_still_writes_a_complete_log(tmp_path):
    """The RC is captured around `set -e` so a failing rsync cannot truncate the log — the log's
    EXIT line and destination counts are the operator's verdict, and they must exist precisely
    when the pull fails (the truncated-log family, pinned)."""
    src = tmp_path / "does-not-exist"
    dest = tmp_path / "dest"
    log = tmp_path / "pull.log"

    proc = _run(src, dest, log)

    assert proc.returncode != 0
    text = log.read_text()
    assert "rsync EXIT=" in text and "rsync EXIT=0" not in text
    # The verdict counts the DESTINATION even on failure — never success-shaped, never absent.
    assert "dest files: 0" in text


def test_log_verdict_counts_the_destination(tmp_path):
    """The success measure is what ARRIVED, not what the log narrates (the 2026-08-25 harvest
    lesson): the log must state the destination file count and the newest file."""
    src = tmp_path / "src"
    src.mkdir()
    (src / "a.edf").write_bytes(b"1")
    (src / "b.edf").write_bytes(b"22")
    dest = tmp_path / "dest"
    log = tmp_path / "pull.log"

    proc = _run(src, dest, log)

    assert proc.returncode == 0, proc.stderr
    text = log.read_text()
    assert "dest files: 2" in text
    assert "newest:" in text


def test_never_chmods_an_existing_destination_folder(tmp_path):
    """A chmod on the Synology replaces the folder's ACL with mode bits. `-a` set each archived
    folder to the source's 755 and locked the NFS user out (exit 23 from 2026-10-31). An existing
    destination folder must keep its own mode after a pull."""
    src = tmp_path / "src"
    (src / "2026-11-06").mkdir(parents=True)
    (src / "2026-11-06" / "night.edf").write_bytes(b"n")
    (src / "2026-11-06").chmod(0o755)
    dest = tmp_path / "dest"
    (dest / "2026-11-06").mkdir(parents=True)
    (dest / "2026-11-06").chmod(0o777)
    log = tmp_path / "pull.log"

    proc = _run(src, dest, log)

    assert proc.returncode == 0, proc.stderr
    assert (dest / "2026-11-06" / "night.edf").read_bytes() == b"n"
    assert (dest / "2026-11-06").stat().st_mode & 0o777 == 0o777


def test_the_pull_names_a_writable_destination_before_rsync_runs(tmp_path):
    """The probe is a line in the log on EVERY run, not only a failing one: an operator reading a
    green pull still learns that the destination admitted a write."""
    src = tmp_path / "src"
    src.mkdir()
    (src / "a.edf").write_bytes(b"1")
    dest = tmp_path / "dest"
    log = tmp_path / "pull.log"

    proc = _run(src, dest, log)

    assert proc.returncode == 0, proc.stderr
    text = log.read_text()
    # A fresh destination has no night yet, so the second depth is `none` rather than a guess (§∅).
    assert "dest-writable: root=yes newest-night=none" in text


def test_the_pull_probes_the_newest_night_not_only_the_root(tmp_path):
    """The measured failure was PER-NIGHT — 33 of the 35 night errors named a per-night marker — so a
    root-only probe would have reported a writable destination on the very tree that refused.

    This case is also the whole argument for a probe rather than an exit code: a root refusal and a
    per-night refusal reach the operator as the same single exit code. This test therefore asserts
    the probe line alone. It asserts NOTHING about rsync's exit, because what rsync manages against a
    refused tree is rsync's business and it varies with the host."""
    src = tmp_path / "src"
    src.mkdir()
    (src / "a.edf").write_bytes(b"1")
    dest = tmp_path / "dest"
    night = dest / "2026-10-31"
    night.mkdir(parents=True)
    log = tmp_path / "pull.log"
    night.chmod(0o555)
    try:
        _run(src, dest, log)
    finally:
        night.chmod(0o755)

    text = log.read_text()
    assert "dest-writable: root=yes newest-night=NO" in text
    assert "the DESTINATION refused a probe write before rsync ran" in text


def test_an_unwritable_destination_is_named_beside_the_exit_code(tmp_path):
    """The one fact behind 59 error lines appeared in none of them. It appears here, next to the exit
    code an operator reads, and it names the step that fixes it."""
    src = tmp_path / "src"
    src.mkdir()
    (src / "a.edf").write_bytes(b"1")
    dest = tmp_path / "dest"
    dest.mkdir()
    log = tmp_path / "pull.log"
    dest.chmod(0o555)
    try:
        _run(src, dest, log)
    finally:
        dest.chmod(0o755)

    text = log.read_text()
    assert "dest-writable: root=NO" in text
    assert "the DESTINATION refused a probe write before rsync ran" in text
    assert "restore the inherited ACL" in text
    # The exit code is reported, never asserted away. What rsync manages against a refused tree
    # varies with the host, and the fact an operator needs holds whatever it manages.
    assert "rsync EXIT=" in text


def test_the_remedy_names_the_acl_restore_and_never_a_chmod(tmp_path):
    """#4474 measured that a chmod on the Synology replaces a folder's inherited ACL with plain mode
    bits, and that rsync's own chmod under `-a` is what locked this uid out. So the remedy line must
    name the ACL restore and must not send an operator to a mode change, which would re-apply the
    mechanism behind the outage."""
    src = tmp_path / "src"
    src.mkdir()
    (src / "a.edf").write_bytes(b"1")
    dest = tmp_path / "dest"
    dest.mkdir()
    log = tmp_path / "pull.log"
    dest.chmod(0o555)
    try:
        _run(src, dest, log)
    finally:
        dest.chmod(0o755)

    # The filter carries the script's own prefix. A bare "remedy" matched four lines, because
    # pytest names tmp_path after this test and every path-bearing line then carried the word.
    remedy = [ln for ln in log.read_text().splitlines() if ln.startswith("archive-pull: remedy")]
    assert len(remedy) == 1, remedy
    assert "restore the inherited ACL" in remedy[0]
    assert "never a chmod" in remedy[0]
    assert "chmod g+" not in remedy[0]
    assert "archive-dest-grant" not in log.read_text()


def test_a_writable_destination_gets_no_remedy_line(tmp_path):
    """A remedy printed beside a green run teaches an operator to ignore it. The line appears only
    when the probe actually refused."""
    src = tmp_path / "src"
    src.mkdir()
    (src / "a.edf").write_bytes(b"1")
    dest = tmp_path / "dest"
    log = tmp_path / "pull.log"

    proc = _run(src, dest, log)

    assert proc.returncode == 0, proc.stderr
    text = log.read_text()
    assert "remedy" not in text
    assert "refused a probe write" not in text


def test_the_probe_leaves_nothing_behind_in_the_archive(tmp_path):
    """There is no `--delete` here, so a probe file this script forgets lives in the archive forever
    and counts as an archived file in the pull's own verdict."""
    src = tmp_path / "src"
    src.mkdir()
    (src / "a.edf").write_bytes(b"1")
    dest = tmp_path / "dest"
    dest.mkdir()
    stale = dest / ".tepna-dest-probe.99999"
    stale.write_text("left by a killed run")
    log = tmp_path / "pull.log"

    proc = _run(src, dest, log)

    assert proc.returncode == 0, proc.stderr
    assert not list(dest.glob(".tepna-dest-probe*"))
    assert not stale.exists()
    assert "dest files: 1" in log.read_text()


def test_a_renamed_cpap_edf_leaves_no_copy_under_its_old_name(tmp_path):
    """The box renames an archive EDF that a newer one covers. CPAPDex adds the hours of every file, so
    the old name must not stay here beside the new file."""
    src, dest, log = tmp_path / "src", tmp_path / "dest", tmp_path / "pull.log"
    day = pathlib.Path("cpap-spool", "edf", "DATALOG", "20261003")
    (src / day).mkdir(parents=True)
    (src / day / "a_BRP.edf").write_bytes(b"first")
    (src / day / "b_BRP.edf").write_bytes(b"first b")
    assert _run(src, dest, log).returncode == 0
    (src / day / "a_BRP.edf").rename(src / day / "a_BRP.edf.superseded")
    (src / day / "new_BRP.edf").write_bytes(b"first and more")
    # This name came back with other samples, so it is a new file and it stays.
    (src / day / "b_BRP.edf").rename(src / day / "b_BRP.edf.superseded")
    (src / day / "b_BRP.edf").write_bytes(b"other samples")

    proc = _run(src, dest, log)

    assert proc.returncode == 0, proc.stderr
    assert {p.name: p.read_bytes() for p in (dest / day).iterdir()} == {
        "a_BRP.edf.superseded": b"first",
        "new_BRP.edf": b"first and more",
        "b_BRP.edf.superseded": b"first b",
        "b_BRP.edf": b"other samples",
    }
    assert log.read_text().count("superseded: ") == 1
    assert f"superseded: {day}/a_BRP.edf.superseded" in log.read_text()
    assert _run(src, dest, log).returncode == 0
    assert not (dest / day / "a_BRP.edf").exists()


def _pulled(tmp_path, first: dict, then: dict):
    """Pull `first`, change the source to `then` with a new date, and pull again. Gives the second run."""
    src, dest, log = tmp_path / "src", tmp_path / "captures", tmp_path / "pull.log"
    night = src / "2026-08-25"
    night.mkdir(parents=True)
    for name, body in first.items():
        (night / name).write_bytes(body)
        os.utime(night / name, (1_700_000_000, 1_700_000_000))
    assert _run(src, dest, log).returncode == 0
    log.unlink()
    for name, body in then.items():
        (night / name).write_bytes(body)
    return src, dest, log


def _old_copies(tmp_path) -> dict:
    root = tmp_path / "captures-replaced"
    return {
        str(p.relative_to(root).as_posix()).split("/", 1)[1]: p.read_bytes() for p in root.rglob("*") if p.is_file()
    }


def test_a_file_that_shrinks_on_the_box_keeps_its_old_copy(tmp_path):
    """Read 53, Y1: a source cut to 0 bytes replaced the good copy with exit 0 and no line in the log."""
    src, dest, log = _pulled(tmp_path, {"a.csv": b"x" * 5000, "b.csv": b"same"}, {"a.csv": b""})
    assert _run(src, dest, log).returncode == 0
    assert (dest / "2026-08-25" / "a.csv").read_bytes() == b""
    assert _old_copies(tmp_path) == {"2026-08-25/a.csv": b"x" * 5000}
    text = log.read_text()
    assert "SMALLER: 2026-08-25/a.csv 5000 -> 0 bytes, old copy kept" in text
    assert "old copies: 1 file(s) · " in text
    assert sorted(p.name for p in dest.iterdir()) == ["2026-08-25"], "an old copy inside captures/ reads as a night"


def test_a_file_that_only_grew_keeps_no_old_copy_and_one_with_other_bytes_does(tmp_path):
    src, dest, log = _pulled(
        tmp_path,
        {"grew.csv": b"row 1\n", "other.csv": b"row 1\n", "longer.csv": b"row 1\n"},
        {"grew.csv": b"row 1\nrow 2\n", "other.csv": b"row 9\n", "longer.csv": b"row 9\nrow 2\n"},
    )
    assert _run(src, dest, log).returncode == 0
    assert (dest / "2026-08-25" / "grew.csv").read_bytes() == b"row 1\nrow 2\n"
    assert _old_copies(tmp_path) == {"2026-08-25/other.csv": b"row 1\n", "2026-08-25/longer.csv": b"row 1\n"}
    text = log.read_text()
    assert "grew.csv" not in "".join(ln for ln in text.splitlines() if "old copy kept" in ln)
    assert "changed: 2026-08-25/longer.csv 6 -> 12 bytes, old copy kept" in text and "SMALLER" not in text


def test_a_run_in_which_files_only_grew_leaves_no_folder_of_its_own(tmp_path):
    src, dest, log = _pulled(tmp_path, {"grew.csv": b"row 1\n"}, {"grew.csv": b"row 1\nrow 2\n"})
    assert _run(src, dest, log).returncode == 0
    assert list((tmp_path / "captures-replaced").iterdir()) == []
    assert "old copies: 0 file(s) · " in log.read_text()


def test_two_changes_of_one_file_keep_both_old_copies(tmp_path):
    src, dest, log = _pulled(tmp_path, {"a.csv": b"first"}, {"a.csv": b"other 2"})
    assert _run(src, dest, log).returncode == 0
    (src / "2026-08-25" / "a.csv").write_bytes(b"3")
    assert _run(src, dest, log).returncode == 0
    kept = [p.read_bytes() for p in (tmp_path / "captures-replaced").rglob("a.csv")]
    assert sorted(kept) == [b"first", b"other 2"]


def test_with_no_place_for_an_old_copy_the_run_takes_new_files_only_and_fails(tmp_path):
    src, dest, log = _pulled(tmp_path, {"a.csv": b"x" * 50}, {"a.csv": b"", "new.csv": b"n"})
    (tmp_path / "captures-replaced").rmdir()
    (tmp_path / "captures-replaced").write_text("a file where the folder must be")
    assert _run(src, dest, log).returncode == 1
    assert (dest / "2026-08-25" / "a.csv").read_bytes() == b"x" * 50
    assert (dest / "2026-08-25" / "new.csv").read_bytes() == b"n"
    assert "no place for an old copy at " in log.read_text()


def _mode(p: pathlib.Path) -> int:
    return stat.S_IMODE(p.stat().st_mode)


def _note(src: pathlib.Path, text: str, mode: int = 0o600) -> None:
    (src / "notes").mkdir(parents=True, exist_ok=True)
    (src / "notes" / "2031-03-04.json").write_text(text)
    (src / "notes" / "2031-03-04.json").chmod(mode)
    (src / "notes").chmod(0o755)


def test_a_private_note_goes_to_the_private_folder_and_never_into_the_archive(tmp_path):
    """The share gives each file its own rights, so a note there is open to each account that reaches it."""
    src, dest, log = tmp_path / "src", tmp_path / "dest", tmp_path / "pull.log"
    _note(src, "made-up words", mode=0o644)
    (src / "notes" / "2031-03-04.json.tmp").write_text("half")
    (src / "2031-03-04").mkdir()
    (src / "2031-03-04" / "a.edf").write_bytes(b"1")

    assert _run(src, dest, log).returncode == 0
    assert sorted(p.name for p in dest.iterdir()) == ["2031-03-04"], "a reader of the archive sees nights only"
    private = tmp_path / "private"
    kept = private / "notes" / "2031-03-04.json"
    assert kept.read_text() == "made-up words"
    assert sorted(str(p.relative_to(private)) for p in private.rglob("*")) == ["notes", "notes/2031-03-04.json"]
    assert (_mode(kept), _mode(kept.parent), _mode(private)) == (0o600, 0o700, 0o700)
    text = log.read_text()
    assert "notes EXIT=0 · note files here: 1" in text
    assert "made-up" not in text and "2031-03-04.json" not in text


def test_a_source_with_no_slash_at_its_end_puts_no_note_into_the_archive(tmp_path, monkeypatch):
    src, dest, log = tmp_path / "src", tmp_path / "dest", tmp_path / "pull.log"
    _note(src, "made-up words")
    real = subprocess.run
    seen = []

    def bare(cmd, env, **kw):
        env["TEPNA_ARCHIVE_SRC"] = env["TEPNA_ARCHIVE_SRC"].rstrip("/")
        seen.append(env["TEPNA_ARCHIVE_SRC"])
        return real(cmd, env=env, **kw)

    monkeypatch.setattr(subprocess, "run", bare)
    assert _run(src, dest, log).returncode == 0
    assert seen == [str(src)]
    assert [p for p in dest.rglob("*") if p.is_file()] == []
    assert (tmp_path / "private" / "notes" / "2031-03-04.json").exists()


def test_a_box_with_no_note_yet_is_a_clean_run(tmp_path):
    src, dest, log = tmp_path / "src", tmp_path / "dest", tmp_path / "pull.log"
    src.mkdir()
    (src / "a.edf").write_bytes(b"1")
    assert _run(src, dest, log).returncode == 0
    assert "notes EXIT=0 · note files here: 0" in log.read_text()
    assert list((tmp_path / "private").iterdir()) == []


def test_a_note_file_that_was_cut_on_the_box_keeps_its_good_copy(tmp_path):
    src, dest, log = tmp_path / "src", tmp_path / "dest", tmp_path / "pull.log"
    _note(src, "made-up words")
    assert _run(src, dest, log).returncode == 0
    _note(src, "")
    assert _run(src, dest, log).returncode == 0
    old = [p for p in (tmp_path / "private" / "replaced").rglob("*") if p.is_file()]
    assert [(p.read_text(), _mode(p)) for p in old] == [("made-up words", 0o600)]


def test_a_note_folder_that_cannot_be_made_fails_the_run_and_the_nights_still_arrive(tmp_path):
    src, dest, log = tmp_path / "src", tmp_path / "dest", tmp_path / "pull.log"
    src.mkdir()
    (src / "a.edf").write_bytes(b"1")
    (tmp_path / "private").write_text("a file is in the way")
    assert _run(src, dest, log).returncode != 0
    assert (dest / "a.edf").exists()
    assert "notes EXIT=1" in log.read_text()
