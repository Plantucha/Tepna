# tepna-capture — tests/test_wifi_uplink.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The uplink I/O layer. The decisions are gated in test_wifi_join.py; what is asserted HERE is that
the credential never leaks — into argv, into the API boundary, or onto disk in the clear."""

from __future__ import annotations

import asyncio
import json
import os
import stat

import pytest

import wifi_join as W
import wifi_uplink as U

PW = "correct horse battery"
SSID = "HotelWifi"
PSK = W.derive_psk(SSID, PW)


class Recorder:
    """Stands in for the privileged helper and remembers exactly how it was called."""

    def __init__(self, rc=0, out="", err=""):
        self.rc, self.out, self.err, self.calls = rc, out, err, []

    async def __call__(self, action, args, stdin_text):
        self.calls.append({"action": action, "args": list(args), "stdin": stdin_text})
        return self.rc, self.out, self.err


# ── the security property ─────────────────────────────────────────────────────────────────────────
def test_THE_PSK_TRAVELS_ON_STDIN_AND_NEVER_ON_ARGV():
    # /proc/<pid>/cmdline is world-readable, so a key passed as an argument is readable by every local
    # user for the lifetime of the call. This is the assertion that keeps it off the command line.
    r = Recorder()
    assert asyncio.run(U.join(SSID, PW, runner=r))["ok"]
    call = r.calls[0]
    assert call["stdin"] == f"{SSID.encode().hex()}\n{PSK}\n" and call["args"] == []
    assert PSK in call["stdin"]
    assert not any(PSK in a for a in call["args"])
    assert not any(PW in a for a in call["args"])
    assert PW not in call["stdin"]  # the plaintext is derived away before it is sent


def test_THE_PLAINTEXT_IS_NEVER_WHAT_GETS_STORED(tmp_path):
    U.save_network(str(tmp_path), SSID, PW)
    raw = (tmp_path / "wifi-uplink.json").read_text()
    assert PW not in raw
    assert PSK in raw


def test_THE_STORE_IS_CREATED_UNREADABLE_TO_EVERYONE_ELSE(tmp_path):
    U.save_network(str(tmp_path), SSID, PW)
    mode = stat.S_IMODE(os.stat(tmp_path / "wifi-uplink.json").st_mode)
    assert mode == 0o600, f"credential file is {oct(mode)}"


def test_THE_PUBLIC_VIEW_CANNOT_CARRY_THE_CREDENTIAL(tmp_path):
    view = U.save_network(str(tmp_path), SSID, PW)
    assert PSK not in json.dumps(view)
    assert view == {"ssid": SSID, "security": W.SECURED, "has_credential": True}


def test_AN_OPEN_NETWORK_STORES_NO_CREDENTIAL(tmp_path):
    view = U.save_network(str(tmp_path), "FreeWifi", "", security=W.OPEN)
    assert view["has_credential"] is False
    assert U.load_saved(str(tmp_path))["psk"] is None


def test_AN_OPEN_NETWORK_JOINS_WITHOUT_DERIVING_ANYTHING():
    r = Recorder()
    assert asyncio.run(U.join("FreeWifi", "", security=W.OPEN, runner=r))["ok"]
    assert r.calls[0]["stdin"] == f"{'FreeWifi'.encode().hex()}\nOPEN\n"


# ── refusals ──────────────────────────────────────────────────────────────────────────────────────
def test_A_REJECTED_PASSPHRASE_NEVER_REACHES_THE_HELPER():
    r = Recorder()
    out = asyncio.run(U.join(SSID, "short", runner=r))
    assert out["ok"] is False and "at least" in out["error"]
    assert r.calls == [], "a passphrase we already know is invalid was still sent to root"


def test_SAVING_AN_INVALID_PASSPHRASE_RAISES_RATHER_THAN_WRITING(tmp_path):
    with pytest.raises(ValueError):
        U.save_network(str(tmp_path), SSID, "short")
    assert not (tmp_path / "wifi-uplink.json").exists()


def test_A_FAILED_SCAN_REPORTS_THE_ERROR_AND_NO_NETWORKS():
    out = asyncio.run(U.scan(runner=Recorder(rc=1, err="no such interface")))
    assert out["ok"] is False and out["networks"] == [] and "no such interface" in out["error"]


def test_A_FAILURE_WITH_NO_STDERR_STILL_SAYS_SOMETHING():
    # An empty stderr must not become an empty error string — a blank message reads as success in a UI.
    for coro, kw in ((U.scan, {}), (U.leave, {}), (U.join, {"ssid": SSID, "passphrase": PW})):
        out = asyncio.run(coro(runner=Recorder(rc=3), **kw))
        assert out["ok"] is False and out["error"].strip()


def test_LEAVE_AND_STATUS_REPORT_CLEANLY():
    assert asyncio.run(U.leave(runner=Recorder(out="down")))["ok"]
    bad = asyncio.run(U.status(runner=Recorder(rc=1, err="boom")))
    assert bad["ok"] is False and bad["state"] == "unknown"


def test_STATUS_PARSES_THE_ASSOCIATED_CASE():
    st = asyncio.run(
        U.status(runner=Recorder(out="bssid=aa:bb\nssid=HotelWifi\nwpa_state=COMPLETED\nip_address=10.0.0.9\n"))
    )
    assert st == {"ok": True, "state": "up", "ssid": "HotelWifi", "ip": "10.0.0.9"}


def test_A_HALF_ASSOCIATED_STATE_IS_NOT_REPORTED_AS_UP():
    # SCANNING/ASSOCIATING are not "up". Rounding them up would tell the owner the hotel Wi-Fi is
    # working while nothing routes.
    st = asyncio.run(U.status(runner=Recorder(out="wpa_state=ASSOCIATING\nssid=\n")))
    assert st["state"] == "associating" and st["ssid"] is None


# ── the store's absent / corrupt cases ────────────────────────────────────────────────────────────
def test_NO_SAVED_NETWORK_IS_NONE_NOT_AN_ERROR(tmp_path):
    assert U.load_saved(str(tmp_path)) is None
    assert U.public_view(None) is None


def test_A_CORRUPT_STORE_READS_AS_ABSENT(tmp_path):
    (tmp_path / "wifi-uplink.json").write_text("{ this is not json")
    assert U.load_saved(str(tmp_path)) is None


def test_A_STORE_WITHOUT_AN_SSID_READS_AS_ABSENT(tmp_path):
    (tmp_path / "wifi-uplink.json").write_text('{"psk": "deadbeef"}')
    assert U.load_saved(str(tmp_path)) is None


def test_FORGETTING_IS_IDEMPOTENT_AND_SAYS_WHICH_HAPPENED(tmp_path):
    U.save_network(str(tmp_path), SSID, PW)
    assert U.forget_network(str(tmp_path)) is True
    assert U.forget_network(str(tmp_path)) is False
    assert U.load_saved(str(tmp_path)) is None


# ── the REAL subprocess path ──────────────────────────────────────────────────────────────────────
# Everything above injects a `runner` and therefore never executes `_run` itself — the function that
# actually invokes root. These drive it for real against a stub helper, with the sudo prefix removed.
@pytest.fixture
def stub_helper(tmp_path, monkeypatch):
    def _make(body):
        script = tmp_path / "tepna-wifi.sh"
        script.write_text("#!/usr/bin/env bash\n" + body)
        script.chmod(0o755)
        monkeypatch.setattr(U.helper_path, "resolve", lambda _n: str(script))
        monkeypatch.setattr(U.helper_path, "grant_warning", lambda _p: None)
        monkeypatch.setattr(U, "SUDO", ())
        return script

    return _make


def test_THE_REAL_INVOCATION_PASSES_ARGS_AND_STDIN_THROUGH(stub_helper):
    # Echoes back what it received, so the assertion is on the helper's actual view of the call.
    stub_helper('echo "action=$1 arg=$2"; read -r line; echo "stdin=$line"\n')
    rc, out, _err = asyncio.run(U._run("join", [SSID], stdin_text=PSK + "\n"))
    assert rc == 0
    assert "action=join" in out and f"arg={SSID}" in out
    assert f"stdin={PSK}" in out


def test_A_NONZERO_HELPER_EXIT_IS_SURFACED_WITH_ITS_STDERR(stub_helper):
    stub_helper('echo "did not associate" >&2; exit 6\n')
    out = asyncio.run(U.join(SSID, PW))
    assert out["ok"] is False and "did not associate" in out["error"]


def test_A_HELPER_THAT_HANGS_IS_KILLED_AND_REPORTED(stub_helper):
    # A wedged supplicant must not wedge the daemon. The timeout is the only thing standing between a
    # hung `wpa_cli` and a monitor that never answers again.
    # 3 s, not 30: the bound under test is 0.5 s, so three is already six times the margin — and
    # the length of this sleep is how long the suite takes when the bound is GONE. The mutant that
    # drops the timeout was killed here in 60 s, which under mutmut is not a kill at all but a
    # TIMEOUT, scored UNDECIDED. A test must fail FAST on the mutant it catches, not eventually.
    stub_helper("sleep 3\n")
    rc, _out, err = asyncio.run(U._run("scan", timeout=0.5))
    assert rc == 124 and "timed out" in err


def test_AN_UNSAFELY_OWNED_HELPER_IS_REFUSED_NOT_RUN(tmp_path, monkeypatch):
    # A NOPASSWD sudo grant on a user-writable script is a root escalation. The in-repo copy lives on
    # exactly such a mount, so this refusal is the one that keeps a dev checkout from becoming one.
    script = tmp_path / "tepna-wifi.sh"
    script.write_text("#!/usr/bin/env bash\necho ran\n")
    script.chmod(0o777)
    monkeypatch.setattr(U.helper_path, "resolve", lambda _n: str(script))
    monkeypatch.setattr(U.helper_path, "grant_warning", lambda _p: "not root-owned")
    rc, out, err = asyncio.run(U._run("scan"))
    assert rc == 126 and out == "" and "not root-owned" in err


def test_A_REAL_SCAN_IS_PARSED_END_TO_END(stub_helper):
    stub_helper(
        "printf 'bssid\\tfrequency\\tsignal level\\tflags\\tssid\\n"
        "aa:bb:cc:dd:ee:ff\\t2412\\t-40\\t[WPA2-PSK-CCMP][ESS]\\tHotelWifi\\n"
        "11:22:33:44:55:66\\t2437\\t-72\\t[ESS]\\tFreeWifi\\n'\n"
    )
    out = asyncio.run(U.scan())
    assert out["ok"] is True
    assert [n["ssid"] for n in out["networks"]] == ["HotelWifi", "FreeWifi"]


def test_A_PROCESS_THAT_DIES_DURING_ITS_OWN_TIMEOUT_KILL_IS_NOT_AN_ERROR(monkeypatch):
    # The one branch a real process cannot be made to hit on demand: it times out, and then exits on
    # its own in the instant between the timeout firing and the kill landing. `kill` then raises
    # ProcessLookupError. Letting that escape would turn a routine race into a 500 from the monitor.
    class DeadOnKill:
        returncode = None

        async def communicate(self, _stdin=None):
            await asyncio.sleep(3)  # see the note on the sleep above: long enough to bound, short enough to fail fast

        def terminate(self):
            raise ProcessLookupError("already reaped")

        def kill(self):
            raise ProcessLookupError("already reaped")

    async def _fake_exec(*_a, **_kw):
        return DeadOnKill()

    monkeypatch.setattr(U.helper_path, "resolve", lambda _n: "/nonexistent/tepna-wifi.sh")
    monkeypatch.setattr(U.helper_path, "grant_warning", lambda _p: None)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", _fake_exec)
    rc, _out, err = asyncio.run(U._run("scan", timeout=0.2))
    assert rc == 124 and "timed out" in err


# ── the harvest handover ──────────────────────────────────────────────────────────────────────────
class Scripted:
    """A helper whose reply depends on the action, so a suspend/resume round trip can be driven."""

    def __init__(self, status_out="wpa_state=COMPLETED\nssid=HotelWifi\n"):
        self.status_out, self.calls = status_out, []

    async def __call__(self, action, args, stdin_text):
        self.calls.append({"action": action, "args": list(args), "stdin": stdin_text})
        if action == "status":
            return 0, self.status_out, ""
        return 0, "", ""


def test_A_JOINED_UPLINK_IS_DROPPED_BEFORE_THE_HARVEST(tmp_path):
    U.save_network(str(tmp_path), SSID, PW)
    r = Scripted()
    suspended, detail = asyncio.run(U.suspend_for_harvest(str(tmp_path), runner=r))
    assert suspended is True and SSID in detail
    assert [c["action"] for c in r.calls] == ["status", "leave"]


def test_THE_UPLINK_COMES_BACK_WITH_THE_STORED_KEY_NOT_A_REDERIVATION(tmp_path):
    U.save_network(str(tmp_path), SSID, PW)
    r = Scripted()
    resumed, _d = asyncio.run(U.resume_after_harvest(str(tmp_path), True, runner=r))
    assert resumed is True
    join_call = [c for c in r.calls if c["action"] == "join"][0]
    # The stored PSK, passed through underived, after the name in hex.
    assert join_call["stdin"] == f"{SSID.encode().hex()}\n{PSK}\n"
    assert join_call["args"] == []


def test_RESUME_HAPPENS_EVEN_WHEN_THE_HARVEST_FAILED(tmp_path):
    # The whole reason `harvest_ok` is accepted and ignored: a crashed harvest is when the box most
    # needs to be reachable. Resuming only on success turns a 90-minute window into an outage.
    U.save_network(str(tmp_path), SSID, PW)
    r = Scripted()
    resumed, detail = asyncio.run(U.resume_after_harvest(str(tmp_path), True, harvest_ok=False, runner=r))
    assert resumed is True and "FAILED" in detail
    assert any(c["action"] == "join" for c in r.calls)


def test_NOTHING_IS_DROPPED_WHEN_THERE_IS_NO_WAY_BACK(tmp_path):
    # Uplink joined, but no saved credential: dropping it would be one-way. The harvest's own guard
    # then refuses and skips the night, which is the cheaper loss.
    r = Scripted()
    suspended, detail = asyncio.run(U.suspend_for_harvest(str(tmp_path), runner=r))
    assert suspended is False and "no saved network" in detail
    assert [c["action"] for c in r.calls] == ["status"]  # leave was never called


def test_A_DOWN_UPLINK_NEEDS_NO_SUSPENDING(tmp_path):
    U.save_network(str(tmp_path), SSID, PW)
    r = Scripted(status_out="wpa_state=INTERFACE_DISABLED\n")
    suspended, detail = asyncio.run(U.suspend_for_harvest(str(tmp_path), runner=r))
    assert suspended is False and "already has the radio" in detail


def test_RESUME_DOES_NOTHING_WHEN_NOTHING_WAS_SUSPENDED(tmp_path):
    U.save_network(str(tmp_path), SSID, PW)
    r = Scripted()
    resumed, detail = asyncio.run(U.resume_after_harvest(str(tmp_path), False, runner=r))
    assert resumed is False and "nothing was suspended" in detail
    assert r.calls == []


def test_A_FAILED_SUSPEND_SAYS_SO_RATHER_THAN_CLAIMING_THE_RADIO(tmp_path):
    U.save_network(str(tmp_path), SSID, PW)

    class LeaveFails(Scripted):
        async def __call__(self, action, args, stdin_text):
            if action == "leave":
                return 1, "", "device busy"
            return await Scripted.__call__(self, action, args, stdin_text)

    suspended, detail = asyncio.run(U.suspend_for_harvest(str(tmp_path), runner=LeaveFails()))
    assert suspended is False and "device busy" in detail


def test_A_FAILED_RESUME_IS_REPORTED_NOT_SWALLOWED(tmp_path):
    U.save_network(str(tmp_path), SSID, PW)

    class JoinFails(Scripted):
        async def __call__(self, action, args, stdin_text):
            if action == "join":
                return 1, "", "hotel portal gone"
            return await Scripted.__call__(self, action, args, stdin_text)

    resumed, detail = asyncio.run(U.resume_after_harvest(str(tmp_path), True, runner=JoinFails()))
    assert resumed is False and "hotel portal gone" in detail


def test_AN_OPEN_SAVED_NETWORK_RESUMES_WITHOUT_A_KEY(tmp_path):
    U.save_network(str(tmp_path), "FreeWifi", "", security=W.OPEN)
    r = Scripted()
    assert asyncio.run(U.resume_after_harvest(str(tmp_path), True, runner=r))[0] is True
    assert [c for c in r.calls if c["action"] == "join"][0]["stdin"] == f"{'FreeWifi'.encode().hex()}\nOPEN\n"


def test_THE_ADDRESS_IS_READ_FROM_IP_WHEN_THE_SUPPLICANT_DOES_NOT_REPORT_IT():
    # `wpa_cli status` carries `ip_address=` only when the supplicant itself ran DHCP. This box uses an
    # external dhcpcd, so without this fallback a perfectly working uplink renders as "connected, no
    # address" — which reads as a broken link.
    st = asyncio.run(
        U.status(runner=Recorder(out="wpa_state=COMPLETED\nssid=HotelWifi\nwlp1s0  UP  192.168.1.42/24 fe80::1/64\n"))
    )
    assert st["state"] == "up" and st["ip"] == "192.168.1.42"


def test_THE_SUPPLICANTS_OWN_ADDRESS_WINS_WHEN_IT_HAS_ONE():
    st = asyncio.run(
        U.status(runner=Recorder(out="wpa_state=COMPLETED\nip_address=10.0.0.9\nwlp1s0  UP  192.168.1.42/24\n"))
    )
    assert st["ip"] == "10.0.0.9"


def test_NO_ADDRESS_ANYWHERE_STAYS_NONE_RATHER_THAN_GUESSING():
    st = asyncio.run(U.status(runner=Recorder(out="wpa_state=SCANNING\nwlp1s0  DOWN\n")))
    assert st["ip"] is None


# ── what the PRIVILEGED INVOCATION actually hands out ─────────────────────────────────────────────
# The four tests above drive the real path, but every one of them stubs `resolve` and `grant_warning`
# with argument-ignoring lambdas and sets `SUDO = ()` — so the helper NAME, the path handed to the
# safety check, and the privilege prefix were all unobserved. The 2026-09-28 reformat put `_run` in
# the diff-scoped mutation gate's scope for the first time and three mutants walked straight through:
# `resolve(None)`, `grant_warning(None)` and a dropped `*SUDO`. None is equivalent; all three are this
# function's whole job. These assert the call as the OS would see it, with no process started.
def _record_exec(monkeypatch, returncode=0, out=b"", err=b""):
    """Capture the argv `_run` would execute, without executing anything."""
    seen = {}

    class Fake:
        def __init__(self):
            self.returncode = returncode

        async def communicate(self, _stdin=None):
            return out, err

    async def _exec(*argv, **_kw):
        seen["argv"] = argv
        return Fake()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", _exec)
    return seen


def test_THE_HELPER_IS_RESOLVED_BY_NAME_AND_THAT_PATH_IS_WHAT_IS_SAFETY_CHECKED(monkeypatch):
    asked, checked = [], []
    monkeypatch.setattr(U.helper_path, "resolve", lambda n: asked.append(n) or "/opt/tepna/tepna-wifi.sh")
    monkeypatch.setattr(U.helper_path, "grant_warning", lambda p: checked.append(p) or None)
    seen = _record_exec(monkeypatch)
    asyncio.run(U._run("status"))
    # Resolving anything else — `resolve(None)` survived here — either finds nothing or finds a
    # DIFFERENT executable, and this function's argument is a path that is about to be run as root.
    assert asked == [U.HELPER], "the helper is resolved by its own name"
    # And the safety check must see the path that will actually be executed, not some other value:
    # `grant_warning(None)` survived, and under it a user-writable helper would be run under sudo.
    assert checked == ["/opt/tepna/tepna-wifi.sh"]
    assert seen["argv"][-2:] == ("/opt/tepna/tepna-wifi.sh", "status"), "and it is that path that gets executed"


def test_THE_PRIVILEGE_PREFIX_IS_PART_OF_THE_ARGV(monkeypatch):
    # Every other real-path test sets `SUDO = ()` so it can run unprivileged, which left DROPPING the
    # prefix invisible — the mutant that deletes `*SUDO,` survived. This one keeps the real constant
    # and asserts the shape of the command line instead of running it.
    monkeypatch.setattr(U.helper_path, "resolve", lambda _n: "/opt/tepna/tepna-wifi.sh")
    monkeypatch.setattr(U.helper_path, "grant_warning", lambda _p: None)
    seen = _record_exec(monkeypatch)
    asyncio.run(U._run("join", ["Hotel Wifi", 5]))
    assert seen["argv"] == ("sudo", "-n", "/opt/tepna/tepna-wifi.sh", "join", "Hotel Wifi", "5")
    # `-n` is load-bearing: without it sudo would PROMPT, and a daemon has no terminal to prompt on.
    assert U.SUDO == ("sudo", "-n")


def test_THE_REQUESTED_DEADLINE_IS_THE_ONE_HANDED_TO_THE_HELPER(monkeypatch):
    """The bound must be OBSERVED, not waited out.

    `proc_util.communicate(proc, timeout, …)` → `(proc, None, …)` removes the bound entirely, and a
    test that proves the bound by hanging cannot kill it: an unbounded mutant runs LONGER, and mutmut
    scores a slow mutant as a TIMEOUT — UNDECIDED, which is unmeasured, not killed. So this asserts
    the deadline that was REQUESTED, and finishes instantly for every mutant."""
    got = {}

    async def _fake_comm(proc, timeout, stdin=None):
        got["timeout"] = timeout
        got["stdin"] = stdin
        return b"", b""

    monkeypatch.setattr(U.helper_path, "resolve", lambda _n: "/opt/tepna/tepna-wifi.sh")
    monkeypatch.setattr(U.helper_path, "grant_warning", lambda _p: None)
    monkeypatch.setattr(U.proc_util, "communicate", _fake_comm)
    _record_exec(monkeypatch)
    asyncio.run(U._run("scan", timeout=U.SCAN_TIMEOUT))
    assert got["timeout"] == U.SCAN_TIMEOUT, "an unbounded call is a wedged daemon, not a slow one"
    # And each caller's own constant reaches it — they are not interchangeable.
    asyncio.run(U._run("join", ["x"], stdin_text="psk\n", timeout=U.JOIN_TIMEOUT))
    assert got["timeout"] == U.JOIN_TIMEOUT
    assert got["stdin"] == b"psk\n", "the PSK travels on stdin, never in argv"


# ── a name is bytes (#23182) ──────────────────────────────────────────────────────────────────────
CAFE_TEXT, CAFE_HEX = r"Caf\xc3\xa9", "Café".encode().hex()


def test_A_JOIN_FROM_THE_LIST_SENDS_THE_NAME_ITSELF_AND_ITS_OWN_KEY():
    r = Recorder()
    out = asyncio.run(U.join(CAFE_TEXT, PW, runner=r, ssid_hex=CAFE_HEX))
    assert out["ok"] is True and out["ssid"] == CAFE_TEXT
    assert r.calls[0]["args"] == []
    assert r.calls[0]["stdin"] == f"{CAFE_HEX}\n{W.derive_psk('Café', PW)}\n"


def test_A_PLAIN_NAME_GIVES_ONE_TEXT_WITH_OR_WITHOUT_ITS_HEX():
    for h in (None, SSID.encode().hex()):
        r = Recorder()
        asyncio.run(U.join(SSID, PW, runner=r, ssid_hex=h))
        assert r.calls[0]["args"] == [] and r.calls[0]["stdin"] == f"{SSID.encode().hex()}\n{PSK}\n"


def test_A_REFUSED_NAME_REACHES_NO_HELPER_AND_NO_FILE(tmp_path):
    r = Recorder()
    out = asyncio.run(U.join('a"\nkey_mgmt=NONE', PW, runner=r))
    assert out == {"ok": False, "error": "that network name cannot be written safely"} and r.calls == []
    with pytest.raises(ValueError, match="not readable"):
        U.save_network(str(tmp_path), SSID, PW, ssid_hex="zz")
    assert U.load_saved(str(tmp_path)) is None


def test_THE_REJOIN_AFTER_A_HARVEST_USES_THE_NAME_ITSELF(tmp_path):
    U.save_network(str(tmp_path), CAFE_TEXT, PW, ssid_hex=CAFE_HEX)
    r = Recorder()
    ok, _detail = asyncio.run(U.resume_after_harvest(str(tmp_path), True, True, runner=r))
    assert ok is True
    assert r.calls[0]["args"] == []
    assert r.calls[0]["stdin"] == f"{CAFE_HEX}\n{W.derive_psk('Café', PW)}\n"


def test_A_SAVED_FILE_FROM_BEFORE_THE_HEX_FORM_STILL_REJOINS(tmp_path):
    (tmp_path / "wifi-uplink.json").write_text(json.dumps({"ssid": SSID, "security": W.SECURED, "psk": PSK}))
    r = Recorder()
    assert asyncio.run(U.resume_after_harvest(str(tmp_path), True, True, runner=r))[0] is True
    assert r.calls[0]["stdin"] == f"{SSID.encode().hex()}\n{PSK}\n"
    assert U.saved_for(str(tmp_path), SSID, SSID.encode().hex())["psk"] == PSK


def test_THE_SAVED_NETWORK_IS_FOUND_BY_ITS_BYTES(tmp_path):
    root = str(tmp_path)
    assert U.saved_for(root, SSID) is None
    U.save_network(root, CAFE_TEXT, PW, ssid_hex=CAFE_HEX)
    assert U.saved_for(root, CAFE_TEXT, CAFE_HEX)["ssid_hex"] == CAFE_HEX
    assert U.saved_for(root, "Café")["ssid_hex"] == CAFE_HEX
    assert U.saved_for(root, CAFE_TEXT) is None, "the same text typed is another network"
    assert U.saved_for(root, "a\nb") is None


def test_A_REFUSED_NAME_NEVER_MATCHES_A_SAVED_NAME_THAT_IS_REFUSED_TOO(tmp_path):
    (tmp_path / "wifi-uplink.json").write_text(json.dumps({"ssid": "a\nb", "psk": PSK}))
    assert U.saved_for(str(tmp_path), "c\nd") is None


# ── the join at the start of the daemon ───────────────────────────────────────────────────────────
class Radio:
    """The helper with a state: `status` tells what the last `join` or `leave` did."""

    def __init__(self, up=False, join_rcs=(), addr="192.0.2.7/24"):
        self.up, self.join_rcs, self.calls, self.addr = up, list(join_rcs), [], addr

    async def __call__(self, action, args, stdin_text):
        self.calls.append(action)
        if action == "status":
            return 0, "wpa_state=COMPLETED\n" if self.up else "wpa_state=INTERFACE_DISABLED\n", ""
        if action == "join":
            self.args = list(args)
            self.name_hex, self.key, _end = stdin_text.split("\n")
            rc = self.join_rcs.pop(0) if self.join_rcs else 0
            self.up = rc == 0
            return rc, f"wlan0 UP {self.addr}\n", "" if rc == 0 else "did not associate"
        self.up = False
        return 0, "down", ""


@pytest.fixture(autouse=True)
def free_radio(monkeypatch):
    """The lock, the count and the choice are of the process, so each test gets its own."""
    monkeypatch.setattr(U, "_harvests", 0)
    monkeypatch.setattr(U, "_owed", False)
    monkeypatch.setattr(U, "_choice", None)
    monkeypatch.setattr(U, "_RADIO", asyncio.Lock())


def _start(root, radio, between=None):
    """Run the start join with no real wait. `between(n)` runs in the wait before try `n`."""
    waits = []

    async def sleep(s):
        waits.append(s)
        if between:
            got = between(len(waits) - 1)
            if got is not None:
                await got

    return asyncio.run(U.rejoin_at_start(str(root), sleep=sleep, runner=radio)), waits


def test_THE_START_JOINS_THE_NETWORK_THAT_A_PERSON_CONNECTED(tmp_path, free_radio, caplog):
    U.save_network(str(tmp_path), CAFE_TEXT, PW, ssid_hex=CAFE_HEX)
    radio = Radio()
    with caplog.at_level("INFO"):
        assert _start(tmp_path, radio) == ((True, None), [0])
    assert radio.calls == ["status", "join"]
    assert (radio.args, radio.name_hex, radio.key) == ([], CAFE_HEX, W.derive_psk("Café", PW))
    said = [(r.levelname, r.getMessage()) for r in caplog.records if r.name == U.log.name]
    assert said == [("INFO", f"wifi: joined '{CAFE_TEXT}' again after the start")]


def test_A_START_JOIN_WITH_NO_ADDRESS_IS_A_JOIN_WITH_A_WARNING(tmp_path, free_radio, caplog):
    U.save_network(str(tmp_path), SSID, PW)
    with caplog.at_level("INFO"):
        assert _start(tmp_path, Radio(addr="169.254.7.9/16")) == ((True, None), [0])
    warned = [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
    assert warned == [f"wifi: joined {SSID}, but the link has no address from that network yet"]


@pytest.mark.parametrize("wish", [None, False, "yes", 1])
def test_ONLY_A_STORED_TRUE_IS_A_WISH(tmp_path, free_radio, wish):
    U.save_network(str(tmp_path), SSID, PW)
    path = tmp_path / "wifi-uplink.json"
    rec = json.loads(path.read_text())
    assert rec.pop("autojoin") is True
    path.write_text(json.dumps(rec if wish is None else {**rec, "autojoin": wish}))
    radio = Radio()
    assert _start(tmp_path, radio) == ((False, None), [0])
    assert radio.calls == []


def test_NOTHING_SAVED_TOUCHES_NO_RADIO(tmp_path, free_radio):
    radio = Radio()
    assert _start(tmp_path, radio) == ((False, None), [0])
    assert radio.calls == []


def test_AN_UPLINK_THAT_IS_UP_IS_LEFT_ALONE(tmp_path, free_radio):
    U.save_network(str(tmp_path), SSID, PW)
    radio = Radio(up=True)
    assert _start(tmp_path, radio) == ((False, "the uplink is up"), [0])
    assert radio.calls == ["status"]


def test_A_ROUTER_THAT_COMES_BACK_LATE_IS_TRIED_AGAIN(tmp_path, free_radio, caplog):
    U.save_network(str(tmp_path), SSID, PW)
    with caplog.at_level("INFO"):
        assert _start(tmp_path, Radio(join_rcs=[6, 6, 0])) == ((True, None), [0, 60, 300])
    late = f"wifi: '{SSID}' did not come back yet: could not join {SSID}: did not associate"
    assert [r.getMessage() for r in caplog.records if r.name == U.log.name] == [
        late,
        late,
        f"wifi: joined '{SSID}' again after the start",
    ]


def test_A_NETWORK_THAT_STAYS_AWAY_ENDS_WITH_ONE_WARNING(tmp_path, free_radio, caplog):
    U.save_network(str(tmp_path), SSID, PW)
    with caplog.at_level("WARNING"):
        assert _start(tmp_path, Radio(join_rcs=[6] * 9)) == (
            (False, f"could not join {SSID}: did not associate"),
            [0, 60, 300, 900],
        )
    assert [r.message for r in caplog.records] == [
        "wifi: the saved network did not come back after the start (could not join HotelWifi: did not associate) — press Connect to try again"
    ]


def test_A_DISCONNECT_BETWEEN_TWO_TRIES_ENDS_THE_JOIN(tmp_path, free_radio):
    U.save_network(str(tmp_path), SSID, PW)
    radio = Radio(join_rcs=[6])
    got = _start(tmp_path, radio, lambda n: U.set_autojoin(str(tmp_path), False) and None if n == 1 else None)
    assert got == ((False, f"could not join {SSID}: did not associate"), [0, 60])
    assert radio.calls == ["status", "join"]


def test_NO_JOIN_WHILE_A_HARVEST_HAS_THE_RADIO_AND_ONE_AFTER_IT(tmp_path, free_radio):
    """The uplink was down when the harvest took the radio, so its resume restores nothing. The next try
    of the start does."""
    U.save_network(str(tmp_path), SSID, PW)
    radio = Radio()
    took = []

    async def take():
        took.append(await U.suspend_for_harvest(str(tmp_path), runner=radio))

    async def give_back():
        took.append(await U.resume_after_harvest(str(tmp_path), took[0][0], runner=radio))

    got = _start(tmp_path, radio, lambda n: {0: take, 2: give_back}[n]() if n in (0, 2) else None)
    assert got == ((True, None), [0, 60, 300])
    assert [t[0] for t in took] == [False, False]
    assert radio.calls == ["status", "status", "join"], "one status of the harvest, then the one try after it"


def test_A_HARVEST_WAITS_FOR_A_JOIN_IN_PROGRESS_AND_THEN_SUSPENDS_IT(tmp_path, free_radio):
    """Without the wait, the harvest reads "down", takes the radio, and the join then lands on top of the
    card."""
    U.save_network(str(tmp_path), SSID, PW)

    async def go():
        in_join, release = asyncio.Event(), asyncio.Event()

        class Slow(Radio):
            async def __call__(self, action, args, stdin_text):
                if action == "join":
                    in_join.set()
                    await release.wait()
                return await super().__call__(action, args, stdin_text)

        radio = Slow()
        start = asyncio.create_task(U.rejoin_at_start(str(tmp_path), sleep=lambda _s: asyncio.sleep(0), runner=radio))
        reached = asyncio.create_task(in_join.wait())
        await asyncio.wait({start, reached}, return_when=asyncio.FIRST_COMPLETED)
        assert in_join.is_set(), "the start ended before its join"
        harvest = asyncio.create_task(U.suspend_for_harvest(str(tmp_path), runner=radio))
        for _ in range(5):
            await asyncio.sleep(0)
        assert radio.calls == ["status"], "the harvest asked before the join ended"
        release.set()
        return await start, await harvest, radio.calls

    start, harvest, calls = asyncio.run(go())
    assert start == (True, None) and harvest[0] is True
    assert calls == ["status", "join", "status", "leave"]


def test_A_HARVEST_THAT_NEVER_TOOK_THE_RADIO_GIVES_NOTHING_BACK(tmp_path, free_radio):
    """A direct read of the card ends while another harvest holds the radio. The count must stay."""
    radio = Radio()

    async def go():
        await U.suspend_for_harvest(str(tmp_path), runner=radio)
        direct = await U.resume_after_harvest(str(tmp_path), None, runner=radio)
        held = U._harvests
        for _ in range(2):
            await U.resume_after_harvest(str(tmp_path), False, runner=radio)
        return direct, held, U._harvests

    assert asyncio.run(go()) == ((False, "the harvest did not take the radio"), 1, 0)


def test_THE_WISH_IS_STORED_BESIDE_THE_KEY_AND_THE_FILE_STAYS_PRIVATE(tmp_path):
    root = str(tmp_path)
    assert U.set_autojoin(root, False) is False and not (tmp_path / "wifi-uplink.json").exists()
    U.save_network(root, SSID, PW)
    before = U.load_saved(root)
    assert U.set_autojoin(root, False) is True
    assert U.load_saved(root) == {**before, "autojoin": False}
    assert stat.S_IMODE(os.stat(tmp_path / "wifi-uplink.json").st_mode) == 0o600
    assert U.set_autojoin(root, True) is True and U.load_saved(root) == before


def test_A_WISH_THAT_CANNOT_BE_STORED_IS_A_WARNING_AND_NO_CRASH(tmp_path, monkeypatch, caplog):
    U.save_network(str(tmp_path), SSID, PW)

    def refuse(*_a):
        raise OSError("read-only file system")

    monkeypatch.setattr(U, "_write_saved", refuse)
    for wanted in (False, True):
        caplog.clear()
        assert U.set_autojoin(str(tmp_path), wanted) is False
        assert [r.getMessage() for r in caplog.records] == [
            f"wifi: could not store that the start joins 'HotelWifi': {wanted} (OSError('read-only file system'))"
        ]


# ── a person acts while a card harvest has the radio ──────────────────────────────────────────────
GUEST = "guest network"


class Named(Radio):
    """The radio with the name of its network: a list of every name that a join asked for."""

    def __init__(self, up=False, join_rcs=()):
        super().__init__(up, join_rcs)
        self.joined = []

    async def __call__(self, action, args, stdin_text):
        if action == "join":
            name, key, _end = stdin_text.split("\n")
            self.joined.append((bytes.fromhex(name).decode(), key))
        return await super().__call__(action, args, stdin_text)


def _harvest(root, radio, person, card_ends=True):
    """One harvest over an uplink that is up. `person()` acts in the middle, then the card lets go."""
    U.save_network(str(root), SSID, PW)

    async def go():
        suspended, _why = await U.suspend_for_harvest(str(root), runner=radio)
        assert suspended is True
        await person()
        if card_ends:
            radio.up = False
        radio.joined.clear()
        return await U.resume_after_harvest(str(root), suspended, runner=radio)

    return asyncio.run(go())


def test_A_DISCONNECT_DURING_A_HARVEST_STAYS_IN_FORCE_AT_ITS_END(tmp_path, free_radio):
    radio = Named(up=True)
    got = _harvest(tmp_path, radio, lambda: U.disconnect(runner=radio))
    assert got == (False, "a person disconnected the uplink")
    assert radio.joined == [] and radio.up is False
    assert U._harvests == 0, "the harvest is over, whatever the person did"


def test_A_DISCONNECT_IS_OVER_WHEN_A_LATER_HARVEST_FINDS_THE_UPLINK_UP(tmp_path, free_radio):
    """The helper can fail to take the uplink down. The next harvest does, so it also gives it back."""
    U.save_network(str(tmp_path), SSID, PW)
    radio = Named(up=True)

    async def go():
        await U.disconnect(runner=radio)
        radio.up = True
        suspended, _why = await U.suspend_for_harvest(str(tmp_path), runner=radio)
        return await U.resume_after_harvest(str(tmp_path), suspended, runner=radio)

    assert asyncio.run(go())[0] is True
    assert radio.joined == [(SSID, PSK)]


def test_A_DISCONNECT_BEFORE_THE_SECOND_OF_TWO_HARVESTS_HOLDS_FOR_BOTH(tmp_path, free_radio):
    """The second one finds the uplink down, so it cannot end the Disconnect."""
    U.save_network(str(tmp_path), SSID, PW)
    radio = Named(up=True)

    async def go():
        first, _ = await U.suspend_for_harvest(str(tmp_path), runner=radio)
        await U.disconnect(runner=radio)
        second, _ = await U.suspend_for_harvest(str(tmp_path), runner=radio)
        return [await U.resume_after_harvest(str(tmp_path), s, runner=radio) for s in (first, second)]

    assert asyncio.run(go()) == [
        (False, "another card harvest has the radio"),
        (False, "a person disconnected the uplink"),
    ]
    assert radio.joined == []


@pytest.mark.parametrize("security", [W.SECURED, W.OPEN])
def test_A_CONNECT_DURING_A_HARVEST_IS_THE_NETWORK_THAT_COMES_BACK(tmp_path, free_radio, security):
    """With no "remember" the file still names the old network. The harvest put that one back."""
    radio = Named(up=True)
    word = "" if security == W.OPEN else "guest word"
    got = _harvest(tmp_path, radio, lambda: U.connect(GUEST, word, security, runner=radio))
    assert got[0] is True
    assert radio.joined == [(GUEST, "OPEN" if security == W.OPEN else W.derive_psk(GUEST, word))]


def test_A_CONNECT_DURING_A_HARVEST_THAT_STILL_HOLDS_IS_LEFT_ALONE(tmp_path, free_radio):
    radio = Named(up=True)
    got = _harvest(tmp_path, radio, lambda: U.connect(GUEST, "guest word", runner=radio), card_ends=False)
    assert got == (False, "the uplink is up")
    assert radio.joined == [] and radio.up is True


def test_A_CONNECT_THAT_FAILED_DURING_A_HARVEST_CHOOSES_NOTHING(tmp_path, free_radio):
    radio = Named(up=True, join_rcs=[1])
    got = _harvest(tmp_path, radio, lambda: U.connect(GUEST, "guest word", runner=radio))
    assert got[0] is True
    assert radio.joined == [(SSID, PSK)]


def test_A_FORGET_DURING_A_HARVEST_ALSO_REMOVES_THE_KEY_IN_MEMORY(tmp_path, free_radio):
    radio = Named(up=True)

    async def person():
        await U.connect(GUEST, "guest word", runner=radio)
        U.forget_network(str(tmp_path))

    assert _harvest(tmp_path, radio, person) == (False, "nothing saved to rejoin")
    assert radio.joined == []


def test_A_FORGET_DOES_NOT_END_A_DISCONNECT(tmp_path, free_radio):
    radio = Named(up=True)

    async def person():
        await U.disconnect(runner=radio)
        U.forget_network(str(tmp_path))
        U.save_network(str(tmp_path), SSID, PW)

    assert _harvest(tmp_path, radio, person) == (False, "a person disconnected the uplink")


@pytest.mark.parametrize("act", ["disconnect", "suspend"])
def test_THE_JOIN_AT_THE_END_OF_A_HARVEST_HOLDS_THE_RADIO(tmp_path, free_radio, act):
    """A Disconnect that came in the middle of that join lost: the join ended after it."""
    U.save_network(str(tmp_path), SSID, PW)
    order = []

    class Slow(Radio):
        async def __call__(self, action, args, stdin_text):
            if action == "join":
                order.append("join starts")
                await asyncio.sleep(0.01)
                order.append("join ends")
            if action == "leave":
                order.append("leave")
            return await super().__call__(action, args, stdin_text)

    radio = Slow(up=True)

    async def go():
        suspended, _why = await U.suspend_for_harvest(str(tmp_path), runner=radio)
        order.clear()
        back = asyncio.create_task(U.resume_after_harvest(str(tmp_path), suspended, runner=radio))
        while not order:
            await asyncio.sleep(0)
        await (
            U.disconnect(runner=radio) if act == "disconnect" else U.suspend_for_harvest(str(tmp_path), runner=radio)
        )
        await back

    asyncio.run(asyncio.wait_for(go(), 5))
    assert order == ["join starts", "join ends", "leave"] and radio.up is False


@pytest.mark.parametrize("ends", ["the one that suspended ends first", "the one that suspended ends last"])
@pytest.mark.parametrize("person", ["nobody", "before", "between"])
def test_OF_TWO_HARVESTS_ONLY_THE_LAST_TO_END_JOINS(tmp_path, free_radio, ends, person):
    """The nightly loop and a manual pull can overlap. The first to end took the radio from the other."""
    U.save_network(str(tmp_path), SSID, PW)
    radio = Named(up=True)

    async def go():
        if person == "before":
            await U.connect(GUEST, "guest word", runner=radio)
        a, _ = await U.suspend_for_harvest(str(tmp_path), runner=radio)
        b, _ = await U.suspend_for_harvest(str(tmp_path), runner=radio)
        assert (a, b) == (True, False)
        if person == "between":
            await U.connect(GUEST, "guest word", runner=radio)
            radio.up = False  # the card takes it
        radio.joined.clear()
        first, last = (a, b) if "first" in ends else (b, a)
        early = await U.resume_after_harvest(str(tmp_path), first, runner=radio)
        assert early == (False, "another card harvest has the radio") and radio.joined == []
        return await U.resume_after_harvest(str(tmp_path), last, runner=radio)

    assert asyncio.run(go())[0] is True
    assert [name for name, _key in radio.joined] == [SSID if person == "nobody" else GUEST]
    assert (U._harvests, U._owed) == (0, False)


@pytest.mark.parametrize("person", ["nobody", "connect", "a harvest before"])
def test_A_LINK_THAT_FAILED_BY_ITSELF_STAYS_DOWN(tmp_path, free_radio, person):
    U.save_network(str(tmp_path), SSID, PW)
    radio = Named(up=True)

    async def go():
        if person == "connect":
            await U.connect(GUEST, "guest word", runner=radio)
        if person == "a harvest before":
            before, _ = await U.suspend_for_harvest(str(tmp_path), runner=radio)
            await U.resume_after_harvest(str(tmp_path), before, runner=radio)
        radio.up = False
        radio.joined.clear()
        suspended, _why = await U.suspend_for_harvest(str(tmp_path), runner=radio)
        return await U.resume_after_harvest(str(tmp_path), suspended, runner=radio)

    assert asyncio.run(go()) == (False, "uplink is idle — nothing was suspended")
    assert radio.joined == []


def test_A_CONNECT_DURING_A_HARVEST_THAT_SUSPENDED_NOTHING_ALSO_COMES_BACK(tmp_path, free_radio):
    radio = Named()

    async def go():
        suspended, _why = await U.suspend_for_harvest(str(tmp_path), runner=radio)
        assert suspended is False
        await U.connect(GUEST, "guest word", runner=radio)
        radio.up = False
        radio.joined.clear()
        return await U.resume_after_harvest(str(tmp_path), suspended, runner=radio)

    assert asyncio.run(go())[0] is True
    assert [name for name, _key in radio.joined] == [GUEST]


def test_A_HARVEST_THAT_COULD_NOT_ASK_FOR_THE_RADIO_HOLDS_NOTHING(tmp_path, free_radio):
    """Its caller got an exception and no answer, so it gives nothing back."""

    async def broken(*_a):
        raise RuntimeError("no helper")

    with pytest.raises(RuntimeError, match="no helper"):
        asyncio.run(U.suspend_for_harvest(str(tmp_path), runner=broken))
    assert (U._harvests, U._owed) == (0, False)


def test_NO_BYTE_OF_THE_NAME_REACHES_THE_HELPER_AS_TEXT():
    """Root writes the name into the config of its supplicant. As hex, no name can add a line to it."""
    name = 'a"\n}\nnetwork={ é'
    r = Recorder()
    assert asyncio.run(U.join("as shown", PW, runner=r, ssid_hex=name.encode().hex()))["ok"]
    first, key, end = r.calls[0]["stdin"].split("\n")
    assert bytes.fromhex(first).decode("utf-8") == name and len(key) == 64 and end == ""


@pytest.mark.parametrize("err, said", [("did not associate\n", "did not associate"), ("", "rc=6")])
def test_A_REFUSED_JOIN_NAMES_THE_NETWORK_AND_THE_REASON(err, said):
    out = asyncio.run(U.join(SSID, PW, runner=Recorder(rc=6, err=err)))
    assert out == {"ok": False, "error": f"could not join {SSID}: {said}"}


# ── joined, and no address (H3) ───────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("out", ["", "wlan0 UP\n", "wlan0 UP fe80::1/64\n", "wlan0 UP 169.254.7.9/16\n"])
def test_A_JOIN_WITH_NO_ADDRESS_SAYS_SO_AND_STAYS_A_JOIN(out):
    got = asyncio.run(U.join(SSID, PW, runner=Recorder(out=out)))
    assert got["ok"] is True, "the key is right, so the caller must keep it"
    assert got["warning"] == f"joined {SSID}, but the link has no address from that network yet"


@pytest.mark.parametrize("out", ["wlan0 UP 192.0.2.7/24\n", "wlan0 UP 169.254.7.9/16 192.0.2.7/24 fe80::1/64\n"])
def test_A_JOIN_WITH_AN_ADDRESS_CARRIES_NO_WARNING(out):
    got = asyncio.run(U.join(SSID, PW, runner=Recorder(out=out)))
    assert got == {"ok": True, "ssid": SSID, "detail": out.strip()}


def test_THE_REJOIN_AFTER_A_HARVEST_NAMES_A_LINK_WITH_NO_ADDRESS(tmp_path):
    U.save_network(str(tmp_path), SSID, PW)
    ok, said = asyncio.run(U.resume_after_harvest(str(tmp_path), True, runner=Recorder(out="wlan0 UP\n")))
    assert ok is True and said.endswith(f" — joined {SSID}, but the link has no address from that network yet")
    ok, said = asyncio.run(U.resume_after_harvest(str(tmp_path), True, runner=Recorder(out="wlan0 UP 192.0.2.7/24\n")))
    assert ok is True and "no address" not in said


def test_A_HARVEST_THAT_KEEPS_THE_RADIO_IS_THE_REASON_OF_THE_START_JOIN(tmp_path, free_radio, monkeypatch):
    U.save_network(str(tmp_path), SSID, PW)
    monkeypatch.setattr(U, "_harvests", 1)
    radio = Radio()
    assert _start(tmp_path, radio) == ((False, "a card harvest has the radio"), list(U.START_JOIN_WAITS_S))
    assert radio.calls == []


def test_A_CONNECT_KEEPS_THE_BYTES_OF_THE_NAME_FOR_THE_END_OF_THE_HARVEST(tmp_path, free_radio):
    radio = Named(up=True)
    got = _harvest(tmp_path, radio, lambda: U.connect(CAFE_TEXT, PW, runner=radio, ssid_hex=CAFE_HEX))
    assert got[0] is True
    assert radio.joined == [("Café", W.derive_psk("Café", PW))]


def test_A_CHOICE_THAT_IS_OVER_IS_NO_CHOICE(tmp_path, free_radio, monkeypatch):
    """None is the one word for "a person chose nothing": after a Forget, and when the uplink is up again."""
    monkeypatch.setattr(U, "_choice", {"ssid": SSID})
    U.forget_network(str(tmp_path))
    assert U._choice is None
    U.save_network(str(tmp_path), SSID, PW)
    monkeypatch.setattr(U, "_choice", U._OFF)
    asyncio.run(U.suspend_for_harvest(str(tmp_path), runner=Radio(up=True)))
    assert U._choice is None
