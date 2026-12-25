# tepna-capture — tests/test_polar_mirror.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The device mirror. What is pinned:
#
#   * REDACTION. `/U/0/USERID.BPB` holds the owner's real name and Polar account UUID, and
#     `/SYS/BT/<n>/BTDEV.BPB` holds each paired host's address and a 128-bit key. A mirror is personal
#     data and pairing secrets, so `--redact` must actually cover BOTH — the second was missed on the
#     first pass and only added after reading the bytes.
#   * TRUST. Bonded-but-untrusted is indistinguishable from unbonded at the ATT layer and makes every
#     PS-FTP call fail with a message about BlueZ. The mirror repairs it before doing anything else.
#   * RESUMABILITY. The link dies mid-run routinely; a file already local must not be re-fetched, and a
#     failure on one file must not lose the ones already written.

import asyncio
import json
import os

import pytest

import polar_mirror as pm


def _run(c):
    return asyncio.run(c)


class _FakeFs:
    """A PS-FTP session over an in-memory tree. `hangs` names paths that never answer."""

    def __init__(self, tree, blobs, hangs=(), errors=()):
        self.tree, self.blobs, self.hangs, self.errors = tree, blobs, set(hangs), set(errors)
        self.fetched = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def list_dir(self, path):
        if path not in self.tree:
            raise RuntimeError(f"no such dir {path}")
        return self.tree[path]

    async def list_dir_ex(self, path):
        """`(entries, truncated)` — what `walk` actually calls. `truncated` is driven by `self.cut` so
        a test can hand the mirror a listing that was cut short, which is the case a fake that only
        knows `list_dir` cannot express at all."""
        return await self.list_dir(path), path in getattr(self, "cut", ())

    async def get(self, path, timeout=0):
        self.fetched.append(path)
        if path in self.hangs:
            # FINITE, and far past the bound of the test: a mirror with no bound then returns the file and the
            # test fails. An endless sleep would leave that mutant undecided.
            await asyncio.sleep(1.0)
        if path in self.errors:
            raise RuntimeError("PS-FTP error 106")
        return self.blobs[path]


TREE = {
    "/": [("SYS/", 0), ("U/", 0), ("DEVICE.BPB", 4)],
    "/SYS/": [("BT/", 0)],
    "/SYS/BT/": [("0/", 0)],
    "/SYS/BT/0/": [("BTDEV.BPB", 6)],
    "/U/": [("0/", 0)],
    "/U/0/": [("USERID.BPB", 5)],
}
BLOBS = {"/DEVICE.BPB": b"dev!", "/SYS/BT/0/BTDEV.BPB": b"secret", "/U/0/USERID.BPB": b"name!"}


def _patch(monkeypatch, fs, trusted="already trusted"):
    monkeypatch.setattr(pm.psftp, "PolarPsFtp", lambda addr: fs)
    monkeypatch.setattr(pm, "ensure_trusted", lambda a: trusted)


def test_the_whole_tree_is_walked_and_pulled(monkeypatch, tmp_path):
    fs = _FakeFs(TREE, BLOBS)
    _patch(monkeypatch, fs)
    res = _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    assert res["n_files_seen"] == 3
    assert open(os.path.join(tmp_path, "DEVICE.BPB"), "rb").read() == b"dev!"
    assert open(os.path.join(tmp_path, "SYS/BT/0/BTDEV.BPB"), "rb").read() == b"secret"
    assert json.load(open(os.path.join(tmp_path, "MANIFEST.json")))["files"]["/DEVICE.BPB"]["status"] == "pulled"


def test_redaction_covers_the_bonding_keys_not_just_the_name(monkeypatch, tmp_path):
    """The bonding table is the STRONGER reason to redact: it holds other hosts' pairing secrets."""
    fs = _FakeFs(TREE, BLOBS)
    _patch(monkeypatch, fs)
    _run(pm.mirror("AA:BB", str(tmp_path), redact=True))
    for p in ("U/0/USERID.BPB", "SYS/BT/0/BTDEV.BPB"):
        body = open(os.path.join(tmp_path, p)).read()
        assert "REDACTED" in body, f"{p} was written verbatim"
    assert "/U/0/USERID.BPB" not in fs.fetched, "a redacted file must not even be fetched"
    assert open(os.path.join(tmp_path, "DEVICE.BPB"), "rb").read() == b"dev!", "non-PII is untouched"


def test_a_file_already_local_is_not_refetched(monkeypatch, tmp_path):
    os.makedirs(tmp_path, exist_ok=True)
    open(os.path.join(tmp_path, "DEVICE.BPB"), "wb").write(b"dev!")
    fs = _FakeFs(TREE, BLOBS)
    _patch(monkeypatch, fs)
    res = _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    assert "/DEVICE.BPB" not in fs.fetched
    assert res["files"]["/DEVICE.BPB"]["status"] == "already local"


def test_a_local_file_of_the_wrong_size_is_refetched(monkeypatch, tmp_path):
    open(os.path.join(tmp_path, "DEVICE.BPB"), "wb").write(b"xx")
    fs = _FakeFs(TREE, BLOBS)
    _patch(monkeypatch, fs)
    _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    assert open(os.path.join(tmp_path, "DEVICE.BPB"), "rb").read() == b"dev!"


def test_a_hanging_path_is_bounded_and_the_rest_still_arrive(monkeypatch, tmp_path):
    """Some paths never answer. One of them must not consume the window."""
    monkeypatch.setattr(pm, "FILE_TIMEOUT", 0.05 - 10)  # the outer bound is this value plus 10 s
    fs = _FakeFs(TREE, BLOBS, hangs={"/DEVICE.BPB"})
    _patch(monkeypatch, fs)
    res = _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    assert "TIMEOUT" in res["files"]["/DEVICE.BPB"]["status"]
    assert res["files"]["/U/0/USERID.BPB"]["status"] == "pulled"


def test_a_real_psftp_error_is_recorded_against_the_file(monkeypatch, tmp_path):
    fs = _FakeFs(TREE, BLOBS, errors={"/U/0/USERID.BPB"})
    _patch(monkeypatch, fs)
    res = _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    assert "error 106" in res["files"]["/U/0/USERID.BPB"]["status"]


def test_a_size_mismatch_is_flagged_rather_than_accepted(monkeypatch, tmp_path):
    fs = _FakeFs(TREE, {**BLOBS, "/DEVICE.BPB": b"longer-than-declared"})
    _patch(monkeypatch, fs)
    res = _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    assert "size differs" in res["files"]["/DEVICE.BPB"]["status"]


def test_an_unlistable_directory_is_recorded_not_fatal(monkeypatch, tmp_path):
    tree = {**TREE, "/": [("GONE/", 0), ("DEVICE.BPB", 4)]}
    fs = _FakeFs(tree, BLOBS)
    _patch(monkeypatch, fs)
    res = _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    assert "/GONE/" in res["errors"]
    assert res["files"]["/DEVICE.BPB"]["status"] == "pulled"


def test_a_truncated_listing_is_recorded_as_an_error_and_the_rest_still_mirrors(monkeypatch, tmp_path):
    """A CUT LISTING IS THE ONE FAILURE A MIRROR CANNOT SHRUG OFF, because the manifest is what later
    analysis reads to say what was on the device. Measured on the real Verity: the USB pipe's `/U/0/`
    lost 2 of 6 entries — one of them a session directory holding 22 `.REC` recordings — and the tool
    reported success. So the pull of what DID arrive must proceed (a partial mirror beats none), and
    the omission must be stated (`psftp.TruncatedProtobuf`)."""
    fs = _FakeFs(TREE, BLOBS)
    fs.cut = {"/"}
    _patch(monkeypatch, fs)
    res = _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    assert "/" in res["errors"] and "TRUNCATED" in res["errors"]["/"]
    assert res["files"]["/DEVICE.BPB"]["status"] == "pulled", "the entries that DID arrive still pull"


def test_a_complete_listing_leaves_the_manifest_errors_empty(monkeypatch, tmp_path):
    """Positive control for the test above — a truncation flag that is always set says nothing."""
    fs = _FakeFs(TREE, BLOBS)
    _patch(monkeypatch, fs)
    res = _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    assert res["errors"] == {}


def test_the_walk_has_a_depth_limit(monkeypatch, tmp_path):
    """A device that reports a directory containing itself must not recurse forever."""
    fs = _FakeFs(
        {
            "/": [("A/", 0)],
            "/A/": [("A/", 0)],
            "/A/A/": [("A/", 0)],
            "/A/A/A/": [("A/", 0)],
            "/A/A/A/A/": [("A/", 0)],
            "/A/A/A/A/A/": [("A/", 0)],
            "/A/A/A/A/A/A/": [("A/", 0)],
            "/A/A/A/A/A/A/A/": [("A/", 0)],
        },
        {},
    )
    _patch(monkeypatch, fs)
    res = _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    # EXACTLY seven, not "at most eight". A bound satisfied by 5, 6, 7 and 8 alike cannot see any of
    # the arithmetic that produces it, and the mutation gate proved that: the starting depth, the
    # `>` vs `>=`, `max_depth`'s default and the `depth + 1` step all survived behind `<= 8`. Seven is
    # `depth` 0…6 inclusive under `if depth > max_depth: return`, i.e. the root plus six levels.
    assert sorted(res["dirs"]) == ["/"] + ["/" + "A/" * n for n in range(1, 7)]


def test_the_depth_limit_is_the_ARGUMENT_not_a_constant(monkeypatch, tmp_path):
    """`walk` is called with the default from `mirror`, so dropping `max_depth` from the recursive call
    is invisible there — the parameter has to be exercised with a value that is not the default."""
    fs = _FakeFs(
        {"/": [("A/", 0)], "/A/": [("A/", 0)], "/A/A/": [("A/", 0)], "/A/A/A/": [("A/", 0)], "/A/A/A/A/": [("A/", 0)]},
        {},
    )
    out = {"dirs": {}, "files": {}, "errors": {}}
    _run(pm.walk(fs, "/", out, max_depth=2))
    assert sorted(out["dirs"]) == ["/", "/A/", "/A/A/"]


def test_a_directory_LISTING_that_never_answers_is_bounded(monkeypatch, tmp_path):
    """The file pull is bounded (above); the LISTING had no test, so its timeout could be dropped
    entirely and one unanswering directory would hang the whole mirror — on a link that fails every
    few minutes, which is the condition this tool was written for."""
    monkeypatch.setattr(pm, "LIST_TIMEOUT", 0.05)

    class _HangingList(_FakeFs):
        async def list_dir_ex(self, path):
            if path == "/SYS/":
                # Long enough that the 0.05 s bound always cancels it first; short enough that a walk
                # with NO bound fails this test in a second instead of hanging it (a hang is never a verdict).
                await asyncio.sleep(1.0)
                raise AssertionError("the listing was never bounded")
            return await super().list_dir_ex(path)

    fs = _HangingList(TREE, BLOBS)
    _patch(monkeypatch, fs)
    res = _run(pm.mirror("AA:BB", str(tmp_path), redact=False))
    assert "TimeoutError" in res["errors"]["/SYS/"]
    assert res["files"]["/DEVICE.BPB"]["status"] == "pulled", "the rest of the tree still mirrors"


# ── trust ───────────────────────────────────────────────────────────────────────────────────────────


def test_trust_is_set_when_missing(monkeypatch):
    calls = []

    class _R:
        stdout = "Paired: yes\nBonded: yes\nTrusted: no\n"

    def run(cmd, **k):
        calls.append(cmd)
        return _R()

    monkeypatch.setattr(pm.subprocess, "run", run)
    msg = pm.ensure_trusted("AA:BB")
    assert "trust set" in msg and "UNLIKELY_ERROR" in msg
    assert ["bluetoothctl", "trust", "AA:BB"] in calls


def test_trust_is_left_alone_when_present(monkeypatch):
    class _R:
        stdout = "Trusted: yes\n"

    monkeypatch.setattr(pm.subprocess, "run", lambda *a, **k: _R())
    assert pm.ensure_trusted("AA:BB") == "already trusted"


def test_no_bluetoothctl_is_reported_rather_than_raising(monkeypatch):
    def boom(*a, **k):
        raise FileNotFoundError("bluetoothctl")

    monkeypatch.setattr(pm.subprocess, "run", boom)
    assert "could not check/set trust" in pm.ensure_trusted("AA:BB")


# ── CLI ─────────────────────────────────────────────────────────────────────────────────────────────


def test_main_guards_the_link_and_summarises(monkeypatch, tmp_path, capsys):
    guarded = {"n": 0}
    monkeypatch.setattr(pm, "require_free_link", lambda: guarded.__setitem__("n", 1))
    fs = _FakeFs(TREE, BLOBS)
    _patch(monkeypatch, fs)
    assert pm.main(["--address", "AA:BB", "--out", str(tmp_path)]) == 0
    out = json.loads(capsys.readouterr().out)
    assert guarded["n"] == 1, "the daemon precondition must be checked before touching the radio"
    assert out["pulled"] == 3 and out["failed"] == {}


def test_main_reports_failures_separately(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(pm, "require_free_link", lambda: None)
    fs = _FakeFs(TREE, BLOBS, errors={"/DEVICE.BPB"})
    _patch(monkeypatch, fs)
    pm.main(["--address", "AA:BB", "--out", str(tmp_path), "--redact"])
    out = json.loads(capsys.readouterr().out)
    assert "/DEVICE.BPB" in out["failed"]
    assert out["pulled"] == 0, "the other two were redacted, not pulled"


def test_main_counts_the_directories_it_could_not_enumerate(monkeypatch, tmp_path, capsys):
    """§∅ — the summary printed five keys and none of them counted a listing `walk` never got.

    `failed` reads PER-FILE statuses, so a file under a directory that would not list has no entry
    there at all: a run that enumerated five of nine directories printed exactly like a complete one.
    MANIFEST.json always carried `errors`; the number a person reads did not, and it decides whether to
    wipe the device."""
    monkeypatch.setattr(pm, "require_free_link", lambda: None)
    fs = _FakeFs(TREE, BLOBS)
    fs.cut = {"/"}  # the root listing came back cut short — anything below it is missing
    _patch(monkeypatch, fs)
    assert pm.main(["--address", "AA:BB", "--out", str(tmp_path)]) == 1, "a mirror that may omit files is no success"
    printed = capsys.readouterr().out
    out = json.loads(printed[: printed.index("\nINCOMPLETE")])
    assert out["unlisted"] == 1
    assert "/" in out["unlisted_dirs"]
    assert "Do not wipe the device on this run." in printed


# ── the CLI surface itself (mutation: `main` is one function, so every line in it is owed a test) ──
#
# These four tests exist because the mutation gate reported 22 survivors in `main` on the PR that
# added `unlisted`. Every one of them sat on a line that no assertion observed: the help strings a
# person reads to learn that `--out` holds personal data, the `required=True` that stops a mirror from
# running against a default device, the address that reaches the radio, and the printed summary.
# Exit-code assertions alone covered the function without observing any of it.


def test_the_help_text_names_the_tool_and_warns_that_the_mirror_is_personal_data(capsys):
    """`--help` is the only surface that carries these three sentences, and no exit code moves when
    one of them goes blank. The `--out` line is a privacy instruction, not decoration."""
    with pytest.raises(SystemExit) as e:
        pm.main(["--help"])
    assert e.value.code == 0
    # argparse re-wraps a help string to the terminal width, so the comparison runs over collapsed
    # whitespace. Asserting the raw text would pin the wrap column rather than the sentence.
    out = " ".join(capsys.readouterr().out.split())
    assert "Mirror a Polar device's PS-FTP filesystem to disk" in out
    assert "local root (use a gitignored path — this is personal data)" in out
    assert "blank files known to carry personal data" in out


@pytest.mark.parametrize(
    ("argv", "missing"),
    [([], "--address"), (["--address", "AA:BB"], "--out"), (["--out", "/tmp/x"], "--address")],
)
def test_the_address_and_the_destination_are_both_required(argv, missing, capsys):
    """Neither argument may fall back to a default. A mirror that picked its own destination would
    write personal data to a path nobody chose, and one that picked its own address would talk to
    whatever device answered."""
    with pytest.raises(SystemExit) as e:
        pm.main(argv)
    assert e.value.code == 2
    assert missing in capsys.readouterr().err


def test_the_address_on_the_command_line_is_the_device_it_mirrors(monkeypatch, tmp_path):
    """The three parsed arguments reach `mirror` in that order. A mutant that passed `None` for the
    address kept every exit code and every printed count."""
    seen = {}

    async def fake_mirror(address, out, redact):
        seen.update(address=address, out=out, redact=redact)
        return {"dirs": {}, "files": {}, "errors": {}, "trust": "ok", "n_files_seen": 0}

    monkeypatch.setattr(pm, "require_free_link", lambda: None)
    monkeypatch.setattr(pm, "mirror", fake_mirror)
    assert pm.main(["--address", "AA:BB:CC:DD", "--out", str(tmp_path), "--redact"]) == 0
    assert seen == {"address": "AA:BB:CC:DD", "out": str(tmp_path), "redact": True}


def test_the_summary_counts_the_files_seen_and_names_the_manifest_it_wrote(monkeypatch, tmp_path, capsys):
    """Three printed facts that no test read: the count from `walk`, the manifest path a reader opens
    next, and the indent that makes the object legible. `files_seen` is the denominator of every other
    number in the object, so a mutant that read the wrong key published every count over `null`."""
    monkeypatch.setattr(pm, "require_free_link", lambda: None)
    _patch(monkeypatch, _FakeFs(TREE, BLOBS))
    assert pm.main(["--address", "AA:BB", "--out", str(tmp_path)]) == 0
    printed = capsys.readouterr().out
    out = json.loads(printed)
    assert out["files_seen"] == 3, "the count `walk` recorded, not a key that is absent"
    assert out["manifest"] == os.path.join(str(tmp_path), "MANIFEST.json")
    assert '\n  "dirs"' in printed, "two-space indent — a person reads this object"


def test_a_directory_cut_off_by_the_depth_limit_is_reported_as_unlisted(monkeypatch, tmp_path, capsys):
    """API sweep, 2026-12-13 — polar_mirror.py `walk`, the `if depth > max_depth: return` arm.

    A directory the walk refuses to enter for depth is as unenumerated as one whose listing failed or
    came back cut, so it must land in `errors` the same way. Otherwise `unlisted` reads 0, the
    INCOMPLETE line never prints, and a mirror missing a whole subtree reads as complete."""
    fs = _FakeFs(
        {"/": [("A/", 0)], "/A/": [("A/", 0)], "/A/A/": [("A/", 0)], "/A/A/A/": [("X.BPB", 3)]},
        {"/A/A/A/X.BPB": b"abc"},
    )
    out = {"dirs": {}, "files": {}, "errors": {}}
    _run(pm.walk(fs, "/", out, max_depth=2))
    assert sorted(out["dirs"]) == ["/", "/A/", "/A/A/"]
    assert list(out["errors"]) == ["/A/A/A/"], "the directory past the limit is named as unlisted"
    assert "depth limit 2" in out["errors"]["/A/A/A/"]
    # End to end through the summary: the default limit (6) cuts a seven-deep chain at /A/x7.
    monkeypatch.setattr(pm, "require_free_link", lambda: None)
    deep = {"/" + "A/" * n: [("A/", 0)] for n in range(0, 8)}
    _patch(monkeypatch, _FakeFs(deep, {}))
    assert pm.main(["--address", "AA:BB", "--out", str(tmp_path)]) == 1, "a mirror that may omit files is no success"
    printed = capsys.readouterr().out
    assert "\nINCOMPLETE" in printed, "a mirror cut at the depth limit must not read as complete"
    summary = json.loads(printed[: printed.index("\nINCOMPLETE")])
    assert summary["unlisted"] == 1
    assert list(summary["unlisted_dirs"]) == ["/" + "A/" * 7]


# ── read 14, N6 and N7 (board #23336, ruling #23352) ────────────────────────────────────────────────
def _main(monkeypatch, fs, out, *flags):
    monkeypatch.setattr(pm, "require_free_link", lambda: None)
    _patch(monkeypatch, fs)
    return pm.main(["--address", "AA:BB", "--out", str(out), *flags])


def _files(root):
    return {
        os.path.relpath(os.path.join(d, f), root): open(os.path.join(d, f), "rb").read()
        for d, _s, names in os.walk(root)
        for f in names
    }


def test_a_redacted_run_REFUSES_a_folder_that_holds_a_personal_file_in_full(monkeypatch, tmp_path, capsys):
    """To blank it would destroy what can be the only copy; to go on left the name and the keys there."""
    assert _main(monkeypatch, _FakeFs(TREE, BLOBS), tmp_path) == 0
    capsys.readouterr()
    before = _files(tmp_path)
    fs = _FakeFs(TREE, BLOBS)
    asked = []
    monkeypatch.setattr(pm, "require_free_link", lambda: None)
    monkeypatch.setattr(pm.psftp, "PolarPsFtp", lambda addr: fs)
    monkeypatch.setattr(pm, "ensure_trusted", lambda a: asked.append(a))
    assert pm.main(["--address", "AA:BB", "--out", str(tmp_path), "--redact"]) == 2
    out, err = capsys.readouterr()
    assert out == "" and "/SYS/BT/0/BTDEV.BPB" in err and "/U/0/USERID.BPB" in err and "new folder" in err
    assert "DEVICE.BPB" not in err, "it holds nothing personal"
    assert (fs.fetched, asked, _files(tmp_path)) == ([], [], before), "no contact, and no change"


def test_a_redacted_folder_takes_a_second_redacted_run_and_a_new_folder_takes_the_first(monkeypatch, tmp_path):
    out = tmp_path / "new"
    for _ in range(2):
        assert _main(monkeypatch, _FakeFs(TREE, BLOBS), out, "--redact") == 0
        assert pm.unredacted_files(str(out)) == []
    assert (out / "U" / "0" / "USERID.BPB").read_text(encoding="utf-8") == pm.PLACEHOLDER


def test_a_placeholder_with_the_size_of_the_real_file_still_reads_as_redacted(monkeypatch, tmp_path):
    size = len(pm.PLACEHOLDER.encode("utf-8"))
    tree = {"/": [("U/", 0)], "/U/": [("0/", 0)], "/U/0/": [("USERID.BPB", size)]}
    for _ in range(2):
        _patch(monkeypatch, _FakeFs(tree, {}))
        res = _run(pm.mirror("AA:BB", str(tmp_path), redact=True))
        assert res["files"]["/U/0/USERID.BPB"]["status"].startswith("REDACTED")


def test_a_personal_file_that_cannot_be_read_counts_as_full(tmp_path):
    (tmp_path / "SYS" / "BT" / "0").mkdir(parents=True)
    os.symlink(tmp_path / "gone", tmp_path / "SYS" / "BT" / "0" / "BTDEV.BPB")
    assert pm.unredacted_files(str(tmp_path)) == ["/SYS/BT/0/BTDEV.BPB"]
    assert pm.unredacted_files(str(tmp_path / "no-folder")) == []


def test_a_SHORT_file_is_a_failure_and_the_run_says_so(monkeypatch, tmp_path, capsys):
    fs = _FakeFs(TREE, {**BLOBS, "/DEVICE.BPB": b"de"})
    assert _main(monkeypatch, fs, tmp_path) == 1
    out, err = capsys.readouterr()
    summary = json.loads(out)
    assert summary["failed"] == {"/DEVICE.BPB": "SHORT — 2 of 4 bytes"} and summary["pulled"] == 2
    assert "1 file(s) did not arrive whole" in err and "Do not wipe the device" in err
    assert _main(monkeypatch, _FakeFs(TREE, BLOBS), tmp_path) == 0, "the next run takes it again"
    assert (tmp_path / "DEVICE.BPB").read_bytes() == b"dev!"


def test_a_LONGER_file_is_whole(monkeypatch, tmp_path):
    fs = _FakeFs(TREE, {**BLOBS, "/DEVICE.BPB": b"dev! and more"})
    assert _main(monkeypatch, fs, tmp_path) == 0


def test_a_name_of_the_device_cannot_write_outside_the_folder(monkeypatch, tmp_path, capsys):
    tree = {"/": [("../evil.txt", 4), ("a/", 0), ("ok..txt", 2)], "/a/": [("../../evil.txt", 4)]}
    fs = _FakeFs(tree, {"/../evil.txt": b"evil", "/a/../../evil.txt": b"evil", "/ok..txt": b"ok"})
    out = tmp_path / "mirror"
    assert _main(monkeypatch, fs, out) == 1
    failed = json.loads(capsys.readouterr().out)["failed"]
    assert sorted(failed) == ["/../evil.txt", "/a/../../evil.txt"]
    assert all("outside the mirror folder" in v for v in failed.values())
    assert fs.fetched == ["/ok..txt"] and sorted(_files(tmp_path)) == ["mirror/MANIFEST.json", "mirror/ok..txt"]
