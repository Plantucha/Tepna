# tepna-capture — tests/test_polar_pull_names_each_loss.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""A Polar pull that lost something says so.

The pull (`polar_psftp`): a retry after a file landed, a name that leaves the folder, the exit code.
Then the readers: the capture daemon, the evidence envelope and the monitor page.
The ring side is in `test_pull_names_each_loss.py`.

Every device file here is made up."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

import pytest

import acq_evidence_polar
import polar_psftp as ps
import test_polar_psftp_client as PT
from test_capture_coverage_100 import _FakePsFtp, _offline_all
from test_pull_session import _run

MON = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "monitor.html")
A, B, C, D = "20260717010000", "20260718010000", "20260719010000", "20260720010000"  # `new` goes oldest first
REC = "/U/0/20260719/E/034500/"


# ── Polar: a retry after a file landed ──────────────────────────────────────────────────────────────
def _polar(monkeypatch, files):
    c = PT.FakeClient()
    c.dirs = {REC: [(n, len(b)) for n, b in files.items()]}
    c.files = {REC + n: b for n, b in files.items()}
    PT._install(monkeypatch, c)
    monkeypatch.setattr(ps, "_PULL_RETRY_BACKOFF_S", 0)
    return c


def test_A_RETRY_KEEPS_THE_FILE_THAT_THE_FIRST_ATTEMPT_LANDED(tmp_path, monkeypatch):
    """The second attempt found the file on disk and called it an old one: absent from `new_files`, with no
    digest, though this call transferred it."""
    files = {"ACC.REC": b"a" * 90, "HR.REC": b"h" * 70}
    c = _polar(monkeypatch, files)
    real, n = ps.PolarPsFtp.get, {"HR": 0}

    async def get(self, path, *a, **k):
        if path.endswith("HR.REC"):
            n["HR"] += 1
            if n["HR"] == 1:
                raise RuntimeError("the link dropped")
        return await real(self, path, *a, **k)

    monkeypatch.setattr(ps.PolarPsFtp, "get", get)
    m = _run(ps.pull_recording("AA:BB", REC, str(tmp_path)))
    assert n["HR"] == 2, "the control: the first attempt did fail"
    assert sorted(m["new_files"]) == ["ACC.REC", "HR.REC"] and m["ok"] is True
    for row in m["files"]:
        assert row["sha256"] == hashlib.sha256(files[row["name"]]).hexdigest() and not row.get("skipped"), row
    assert c.requested.count(REC + "ACC.REC") == 1, "the retry does not transfer it again"
    # A SECOND CALL did not transfer it, and says so.
    m = _run(ps.pull_recording("AA:BB", REC, str(tmp_path)))
    assert m["new_files"] == [] and all(r["skipped"] is True and r["sha256"] is None for r in m["files"])


# ── Polar: a name that leaves the folder ────────────────────────────────────────────────────────────
@pytest.mark.parametrize("name", ("../../OUT.REC", "../OUT.REC", "/OUT.REC", "X/../../OUT.REC"))
def test_A_NAME_THAT_LEAVES_THE_FOLDER_IS_REFUSED_AND_THE_REST_IS_PULLED(tmp_path, monkeypatch, caplog, name):
    c = _polar(monkeypatch, {name: b"x" * 40, "HR.REC": b"h" * 70})
    out = tmp_path / "a" / "b" / "c"
    with caplog.at_level("WARNING"):
        m = _run(ps.pull_recording("AA:BB", REC, str(out)))
    want = f"PS-FTP {REC}: the name {name!r} goes outside the output folder — not pulled"
    assert [r.getMessage() for r in caplog.records if "outside" in r.getMessage()] == [want]
    assert m["refused"] == [name] and m["ok"] is False and m["new_files"] == ["HR.REC"]
    assert REC + name not in c.requested, "nothing reads a file that has no place to go"
    outside = [f for d, _s, fs in os.walk(tmp_path) for f in fs if not d.startswith(str(out))]
    assert outside == [], outside


def test_a_name_with_dots_that_stays_in_the_folder_is_an_ordinary_name():
    assert [ps.leaves_the_folder(x) for x in ("HR..REC", "..HR.REC", "A/B.REC", "a/...")] == [False] * 4
    assert [ps.leaves_the_folder(x) for x in ("..", "a/..", "../a", "/a")] == [True] * 4


# ── the exit code of the Polar CLI ──────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("bad", (False, True))
def test_THE_POLAR_CLI_EXITS_1_ONLY_WHEN_A_RECORDING_IS_NOT_WHOLE(tmp_path, monkeypatch, capsys, bad):
    files = {"HR.REC": b"h" * 70}
    if bad:
        files["../OUT.REC"] = b"x" * 40
    _polar(monkeypatch, files)
    argv = ["polar_psftp.py", "--address", "AA:BB", "pull", "--session", REC, "--out", str(tmp_path)]
    monkeypatch.setattr(sys, "argv", argv)
    if not bad:
        assert ps.main() is None
        assert "INCOMPLETE" not in capsys.readouterr().out
        return
    with pytest.raises(SystemExit) as exc:
        ps.main()
    out = capsys.readouterr().out
    assert exc.value.code == 1 and "REFUSED" in out and "../OUT.REC" in out and "do not wipe the device" in out


def test_THE_POLAR_CLI_NAMES_THE_FOLDER_AFTER_THE_WHOLE_SESSION_PATH(tmp_path, monkeypatch):
    """Only the slashes at the two ends go. A letter at an end is a part of the name."""
    asked = []

    async def pull(_address, session, out, _adapter):
        asked.append((session, out))
        return {"files": [], "total_bytes": 0, "ok": True, "refused": [], "unenumerated": 0}

    monkeypatch.setattr(ps, "pull_recording", pull)
    argv = ["polar_psftp.py", "--address", "AA:BB", "pull", "--session", "/X0/E/1X/", "--out", str(tmp_path)]
    monkeypatch.setattr(sys, "argv", argv)
    ps.main()
    assert asked == [("/X0/E/1X/", str(tmp_path / "X0_E_1X"))]


# ── the readers ─────────────────────────────────────────────────────────────────────────────────────
def test_THE_DAEMON_ADDS_UP_THE_REFUSED_POLAR_NAMES(tmp_path, monkeypatch, caplog):
    fake = _FakePsFtp([{"path": REC, "date": "20260719", "time": "034500"}], files={REC: ["HR.REC"]})
    fake._refused = {REC: ["../OUT.REC"]}
    with caplog.at_level("WARNING"):
        r = _offline_all(tmp_path, monkeypatch, fake)
    assert r["refused"] == ["../OUT.REC"] and r["ok"] is False and r["pulled"] == 1
    assert "1 offline file name(s) go outside the output folder" in caplog.text


def test_AN_ENVELOPE_OVER_A_REFUSED_NAME_IS_PARTIAL():
    def pull(**kw):
        manifest = {"session": REC, "files": [], "new_files": [], "short": [], "unenumerated": 0, "total_bytes": 0}
        manifest.update(kw)
        meta = {"kind": "exercise", "date": "20260719", "time": "034500", "start_local": "2026-07-19T03:45:00"}
        return acq_evidence_polar.assemble_pull(manifest, device_id="H10-01", session_meta=meta).to_dict()

    assert pull(refused=["../OUT.REC"], ok=False)["completeness"] == "PARTIAL"
    assert pull(refused=[], ok=True)["completeness"] == "UNKNOWN", "the control: an empty folder tells nothing"


def _button(name, call, answer):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the browser-lane extraction cannot run here")
    src = open(MON, encoding="utf-8").read()
    code = []
    for fn in ("polarAsk", name):  # the button sends its request through `polarAsk`
        m = re.search(r"^async function " + fn + r"\(.*?\n\}$", src, re.M | re.S)
        assert m, f"{fn}() is gone or reshaped in monitor.html — this test is stale, fix it"
        code.append(m.group(0))
    prog = (
        "const esc=s=>String(s); const setTimeout=()=>{}; const btn={textContent:'pull',disabled:false};\n"
        f"const api=async()=>({json.dumps(answer)});\n" + "\n".join(code) + "\n"
        f"(async()=>{{ await {call}; console.log(JSON.stringify(btn.textContent)); }})();"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_THE_POLAR_BUTTON_NAMES_WHAT_IS_NOT_WHOLE():
    manifest = {"files": [], "short": ["HR.REC"], "refused": ["../OUT.REC"], "unenumerated": 2, "total_bytes": 0}
    text = _button("doPull", "doPull('a','s',btn)", {"ok": False, "manifest": manifest})
    assert text == "⚠ not complete — 1 short · 1 refused · 2 folder(s) not listed"
    assert _button("doPull", "doPull('a','s',btn)", {"ok": False, "error": "busy"}) == "failed: busy"


@pytest.mark.parametrize(
    "fault, left",
    [
        ({}, False),
        ({"_refused": {REC: ["../OUT.REC"]}}, False),
        ({"_short": {REC: ["ACC.REC: declared 10, got 4 bytes"]}}, True),
        ({"_no_manifest": (REC,)}, True),
        ({"_unenumerated": {REC: 1}}, True),
        ({"_listing": {"unlisted": 1}}, True),
    ],
)
def test_A_POLAR_PASS_SAYS_WHETHER_IT_LEFT_DATA(tmp_path, monkeypatch, fault, left):
    fake = _FakePsFtp([{"path": REC, "date": "20260719", "time": "034500"}], files={REC: ["HR.REC"]})
    for k, v in fault.items():
        setattr(fake, k, v)
    r = _offline_all(tmp_path, monkeypatch, fake)
    assert r["data_left"] is left and r["ok"] is (not fault)
