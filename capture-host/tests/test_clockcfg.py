# tepna-capture — clockcfg tests
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
import asyncio

import pytest
import clockcfg


def test_dur_to_sec_handles_pretty_and_raw():
    assert clockcfg._dur_to_sec("32s") == 32
    assert clockcfg._dur_to_sec("34min 8s") == 2048
    assert clockcfg._dur_to_sec("5s") == 5
    assert clockcfg._dur_to_sec("2048000000") == 2048  # raw microseconds
    assert clockcfg._dur_to_sec("") is None
    assert clockcfg._dur_to_sec(None) is None


def test_split_servers_names_each_entry_that_is_no_server():
    got = clockcfg._split_servers(
        ["192.0.2.123", "bad;rm -rf", "pool.ntp.org", "", "a b", 5, None, "x.example\n", "2001:db8::1"]
    )
    assert got == (["192.0.2.123", "pool.ntp.org", "2001:db8::1"], ["bad;rm -rf", "a b", 5, None, "x.example\n"])
    assert clockcfg._split_servers(5) == ([], [5]), "a value that is no list is one bad entry"
    assert clockcfg._split_servers(("a.example",)) == (["a.example"], [])


def test_kv_parse():
    d = clockcfg._kv("NTP=yes\nNTPSynchronized=yes\nTimezone=America/New_York\n")
    assert d["NTP"] == "yes" and d["Timezone"] == "America/New_York"


# ── the privileged surface ──────────────────────────────────────────────────────────────────────────
# Everything below ends up as argv to a NOPASSWD-sudo helper, so validation IS the security boundary: a
# permissive regex here hands attacker-influenced strings to a root shell. These tests concentrate on the
# refusal paths and on the argv actually handed over. `_run` is stubbed; no timedatectl is invoked.


def _go(coro):
    return asyncio.run(coro)


def _stub_helper(monkeypatch, rc=0, out="done", record=None):
    async def fake_run(*args, timeout=20):
        if record is not None:
            record.append(list(args))
        return rc, out

    monkeypatch.setattr(clockcfg, "_run", fake_run)
    monkeypatch.setattr(clockcfg.os, "access", lambda *a, **k: True)


def test_set_ntp_refuses_an_empty_line(monkeypatch):
    called = []
    _stub_helper(monkeypatch, record=called)
    for nothing in ([], [""]):
        assert _go(clockcfg.set_ntp(nothing, 1024)) == {"ok": False, "detail": "no NTP server given"}
    assert not called


@pytest.mark.parametrize(
    "servers,named",
    [
        (["pool.ntp.org", "bad;server", "162.159.200.1"], "bad;server"),
        (["a.example", "bad_host", "; rm -rf /"], "bad_host, ; rm -rf /"),
        ([5], "5"),
        (5, "5"),
    ],
)
def test_ONE_bad_server_refuses_the_request_and_is_named(monkeypatch, servers, named):
    """The good ones alone would show a check mark, and the person would believe that each one is set."""
    called = []
    _stub_helper(monkeypatch, record=called)
    r = _go(clockcfg.set_ntp(servers, 1024))
    assert r == {"ok": False, "detail": "not a valid NTP server: " + named}
    assert not called, "nothing may change on the box"


def test_a_very_long_bad_server_is_cut_in_the_reply(monkeypatch):
    _stub_helper(monkeypatch)
    assert len(_go(clockcfg.set_ntp(["_" * 5000], 1024))["detail"]) == 400


def test_set_ntp_sends_every_good_server_to_the_helper(monkeypatch):
    rec = []
    _stub_helper(monkeypatch, record=rec)
    r = _go(clockcfg.set_ntp(["pool.ntp.org", "162.159.200.1"], 1024))
    argv = rec[0]
    assert argv[:2] == ["sudo", "-n"], "the privileged path must be non-interactive sudo"
    assert argv[-4:] == ["ntp", "1024", "pool.ntp.org", "162.159.200.1"]
    assert r["ok"] is True and r["servers"] == ["pool.ntp.org", "162.159.200.1"]


@pytest.mark.parametrize("given,expected", [(1, 64), (10**9, 86400), (1024, 1024)])
def test_set_ntp_clamps_the_poll_interval(monkeypatch, given, expected):
    _stub_helper(monkeypatch)
    assert _go(clockcfg.set_ntp(["pool.ntp.org"], given))["poll_max_sec"] == expected


@pytest.mark.parametrize("interval", ["soon", None, float("inf"), float("nan")])
def test_set_ntp_rejects_a_non_numeric_interval(monkeypatch, interval):
    called = []
    _stub_helper(monkeypatch, record=called)
    r = _go(clockcfg.set_ntp(["pool.ntp.org"], interval))
    assert r["ok"] is False and r["detail"] == "bad interval"
    assert not called


def test_sudo_can_be_disabled_for_a_dev_box(monkeypatch):
    rec = []
    _stub_helper(monkeypatch, record=rec)
    _go(clockcfg.set_ntp(["pool.ntp.org"], 1024, sudo=False))
    assert rec[0][0] != "sudo"


@pytest.mark.parametrize("zone", ["UTC", "America/New_York", "Europe/Prague"])
def test_set_tz_accepts_real_zone_names(monkeypatch, zone):
    _stub_helper(monkeypatch)
    assert _go(clockcfg.set_tz(zone))["timezone"] == zone


@pytest.mark.parametrize(
    "zone",
    [
        "",
        "   ",
        None,
        5,
        ["UTC"],
        "Europe/Prague; reboot",
        "$(id)",
        "Europe Prague",
        "Europe/Prague\nreboot",
        "Europe/Prague&&id",
    ],
)
def test_set_tz_refuses_anything_unlike_a_zone(monkeypatch, zone):
    called = []
    _stub_helper(monkeypatch, record=called)
    r = _go(clockcfg.set_tz(zone))
    assert r["ok"] is False and r["detail"] == "bad timezone"
    assert not called, "a rejected timezone must not reach the privileged helper"


def test_tz_regex_alone_permits_a_traversal_shaped_name(monkeypatch):
    """DOCUMENTS A KNOWN GAP rather than asserting a contract we do not have.

    `_TZ_RE` is `^[A-Za-z0-9/_.+-]+$`, which permits '.' and '/', so `../../etc/passwd` passes the
    Python-side validator and IS handed to the helper. Two gates downstream stop it: tepna-clock.sh
    re-checks the same character class and then requires `-f /usr/share/zoneinfo/$zone` to exist, and
    timedatectl itself rejects a non-IANA name. So this is not a live escalation — but the defence is
    entirely downstream, and that `-f` test is itself traversal-relative. Anyone tightening `_TZ_RE`
    (e.g. forbidding '..' outright) should flip this test to the refusal list."""
    rec = []
    _stub_helper(monkeypatch, record=rec)
    r = _go(clockcfg.set_tz("../../etc/passwd"))
    assert r["detail"] != "bad timezone", "if this now fails, _TZ_RE was tightened — move the case above"
    assert rec, "it currently reaches the helper, which is what the downstream gates then reject"


def test_set_tz_trims_surrounding_whitespace(monkeypatch):
    _stub_helper(monkeypatch)
    assert _go(clockcfg.set_tz("  UTC  "))["timezone"] == "UTC"


def test_a_missing_helper_is_reported_not_raised(monkeypatch):
    monkeypatch.setattr(clockcfg.os, "access", lambda *a, **k: False)
    r = _go(clockcfg.sync_now())
    assert r["ok"] is False and "missing" in r["detail"]


def test_a_nonzero_exit_is_reported_as_failure_with_its_output(monkeypatch):
    _stub_helper(monkeypatch, rc=1, out="Failed to set time: Access denied")
    r = _go(clockcfg.sync_now())
    assert r["ok"] is False and "Access denied" in r["detail"]


def test_helper_output_is_truncated(monkeypatch):
    """The output is echoed into a JSON API response; an unbounded blob would be reflected to the UI."""
    _stub_helper(monkeypatch, rc=0, out="x" * 5000)
    assert len(_go(clockcfg.sync_now())["detail"]) <= 400


def test_sync_now_succeeds_on_a_zero_exit(monkeypatch):
    _stub_helper(monkeypatch, rc=0, out="ok")
    assert _go(clockcfg.sync_now())["ok"] is True


def test_run_reports_a_missing_binary_rather_than_raising():
    rc, out = _go(clockcfg._run("definitely-not-a-real-binary-xyz"))
    assert rc == 127 and "not found" in out


def test_status_reports_unavailable_when_timedatectl_is_missing(monkeypatch):
    async def fake_run(*args, timeout=12):
        return 127, "timedatectl not found"

    monkeypatch.setattr(clockcfg, "_run", fake_run)
    st = _go(clockcfg.status())
    assert st["available"] is False
    # PLANT ead75099aee7: nothing was observed, so nothing reads as "observed off" — None, never False.
    assert st["ntp_enabled"] is None and st["synchronized"] is None, st
    assert st["contract"]["synced"] is None and st["contract"]["tz_set"] is None, st["contract"]


def test_status_reads_timezone_and_sync_flag(monkeypatch):
    async def fake_run(*args, timeout=12):
        if "show-timesync" in args:
            return 0, "SystemNTPServers=pool.ntp.org\n"
        return 0, "NTP=yes\nNTPSynchronized=yes\nTimezone=America/New_York\n"

    monkeypatch.setattr(clockcfg, "_run", fake_run)
    st = _go(clockcfg.status())
    assert st["available"] is True and st["timezone"] == "America/New_York"
    # Exact list equality, not `"pool.ntp.org" in st["servers"]`: `servers` is a LIST so `in` would be
    # exact membership anyway, but the substring-looking form trips CodeQL's
    # py/incomplete-url-substring-sanitization (high) — and asserting the whole list is the stronger
    # check regardless, since it also pins that nothing extra was parsed out of the timesync block.
    assert st["synchronized"] is True and st["servers"] == ["pool.ntp.org"]


# ── status(): the two probes, and the parse that feeds every field ──────────────────────────────────
# `status()` is the box's clock health, and the Clock Contract makes it load-bearing: the whole suite
# stores floating wall-clock time, so the HOST's zone and sync state are what make a night's stamps
# mean anything. Existing tests assert the dict for a fake `_run`; nothing observed WHICH commands are
# asked, or that a failed probe is discarded rather than half-parsed.


def _stub_run(monkeypatch, replies):
    """replies: {argv_tuple: (rc, text)}. Records every command actually issued."""
    seen = []

    async def fake(*args, timeout=12):
        seen.append((tuple(args), timeout))
        return replies.get(tuple(args), (1, ""))

    monkeypatch.setattr(clockcfg, "_run", fake)
    return seen


def test_status_asks_timedatectl_both_questions(monkeypatch):
    """Two DIFFERENT sub-commands. `show` carries NTP/Timezone/NTPSynchronized; `show-timesync --all`
    carries the server actually in use. Asking one twice, or dropping `--all`, silently empties half
    the report — and the fields it empties are the ones that say whether the clock can be trusted."""
    seen = _stub_run(
        monkeypatch,
        {
            ("timedatectl", "show"): (0, "NTP=yes\nNTPSynchronized=yes\nTimezone=America/New_York\n"),
            ("timedatectl", "show-timesync", "--all"): (0, "ServerName=time.cloudflare.com\n"),
        },
    )
    r = asyncio.run(clockcfg.status())

    assert ("timedatectl", "show") in [a for a, _t in seen]
    assert ("timedatectl", "show-timesync", "--all") in [a for a, _t in seen], (
        "--all is what makes the active server visible"
    )
    assert r["available"] is True and r["ntp_enabled"] is True and r["synchronized"] is True
    assert r["timezone"] == "America/New_York"
    assert r["server_active"] == "time.cloudflare.com"


def test_a_failed_probe_is_discarded_rather_than_parsed(monkeypatch):
    """`_kv(t) if rc1 == 0 else {}`. On a non-zero exit the text is an ERROR MESSAGE, and parsing it
    yields junk keys — or worse, a stale-looking answer. `available` must go False so the caller knows
    the reading is absent rather than reassuring."""
    _stub_run(monkeypatch, {("timedatectl", "show"): (1, "Failed to connect to bus\n")})
    r = asyncio.run(clockcfg.status())
    assert r["available"] is False
    # None, not False (ABSENCE-SURVEY ead75099aee7): False is "observed off", and nothing was observed.
    assert r["ntp_enabled"] is None and r["synchronized"] is None and r["timezone"] is None


def test_only_the_exact_yes_counts_as_enabled_or_synchronised(monkeypatch):
    """timedatectl answers `yes`/`no`. Anything else — an empty value, a missing key — must read as not
    synchronised, because reporting a clock as synced when it is not is the one error that makes every
    downstream timestamp look trustworthy while being wrong."""
    for val, expected in (("yes", True), ("no", False), ("", False)):
        _stub_run(monkeypatch, {("timedatectl", "show"): (0, f"NTP={val}\nNTPSynchronized={val}\n")})
        r = asyncio.run(clockcfg.status())
        assert r["ntp_enabled"] is expected and r["synchronized"] is expected


def test_kv_splits_only_on_the_first_equals_and_trims(monkeypatch):
    """`split("=", 1)`. A timedatectl value can itself contain `=` (server strings do), and splitting on
    every one truncates the value silently."""
    assert clockcfg._kv("A=b=c\n  K  =  v  \nnoequals\n") == {"A": "b=c", "K": "v"}
    assert "noequals" not in clockcfg._kv("noequals\n"), "a line without = is skipped, not crashed on"


def test_the_utc_offset_is_reported_in_whole_minutes(monkeypatch):
    """The Clock Contract stores floating wall-clock ms and records `offsetMin` in MINUTES east of UTC.
    Reporting seconds here (or rounding the wrong way) mislabels every night by a factor of 60."""
    _stub_run(monkeypatch, {("timedatectl", "show"): (0, "NTP=yes\n")})
    monkeypatch.setattr(clockcfg._time, "localtime", lambda *a: type("T", (), {"tm_gmtoff": -4 * 3600})())
    assert asyncio.run(clockcfg.status())["offset_min"] == -240, "minutes east of UTC, not seconds"


# ── absence drain group 4c: the diff-scoped survivors in status() ───────────────────────────────────
_SHOW = "NTP=yes\nNTPSynchronized=yes\nTimezone=Europe/Prague\nTimeUSec=Sun 2026-10-04 22:00:00 CEST\n"
_SYNC = (
    "SystemNTPServers=10.0.0.1 10.0.0.2\nServerName=10.0.0.1\nFallbackNTPServers=0.pool.ntp.org 1.pool.ntp.org\n"
    "PollIntervalMinUSec=32s\nPollIntervalMaxUSec=34min 8s\nPollIntervalUSec=2048000000\n"
)


def _status_with(monkeypatch, show, sync, gmtoff=7200):
    async def fake_run(*args, timeout=12):
        return show if args[1] == "show" else sync

    class _Lt:
        tm_gmtoff = gmtoff

    monkeypatch.setattr(clockcfg, "_run", fake_run)
    monkeypatch.setattr(clockcfg._time, "localtime", lambda *a: _Lt())
    # the chrony comparison is host_clock's: stub it so these tests never shell out to a real chronyc
    import host_clock

    async def _no_chrony():
        return {"available": False, "sources": [], "tracking": {}}

    monkeypatch.setattr(host_clock, "read_sources", _no_chrony)
    return _go(clockcfg.status())


def test_status_reports_EVERY_field_from_a_full_transcript(monkeypatch):
    st = _status_with(monkeypatch, (0, _SHOW), (0, _SYNC))
    st.pop("can_write")
    assert st == {
        "available": True,
        "ntp_enabled": True,
        "synchronized": True,
        "timezone": "Europe/Prague",
        "offset_min": 120,
        "host_time": "Sun 2026-10-04 22:00:00 CEST",
        "server_active": "10.0.0.1",
        "servers": ["10.0.0.1", "10.0.0.2"],
        "fallback": ["0.pool.ntp.org", "1.pool.ntp.org"],
        "poll_min_sec": 32,
        "poll_max_sec": 2048,
        "poll_now_sec": 2048,
        "contract": {"synced": True, "tz_set": True, "stamp_format": "local-civil, zone-free"},
        "chrony": {"available": False, "sources": [], "tracking": {}},
    }


def test_status_falls_back_to_the_ACTIVE_server_when_no_system_list_is_set(monkeypatch):
    st = _status_with(monkeypatch, (0, _SHOW), (0, "ServerName=10.0.0.9\n"))
    assert st["servers"] == ["10.0.0.9"]


def test_a_FAILED_command_contributes_nothing_even_if_it_printed_key_value_lines(monkeypatch):
    """rc != 0 is the verdict; output beside a failure (an error that happens to contain `=`) is not data."""
    st = _status_with(monkeypatch, (1, _SHOW), (1, _SYNC))
    assert st["timezone"] is None and st["host_time"] is None
    assert st["servers"] is None and st["fallback"] is None and st["poll_now_sec"] is None
    assert st["contract"]["tz_set"] is None


def test_offset_min_floors_a_non_whole_minute_offset_and_passes_an_unknown_one_through(monkeypatch):
    assert _status_with(monkeypatch, (0, _SHOW), (0, _SYNC), gmtoff=-12345)["offset_min"] == -206
    assert _status_with(monkeypatch, (0, _SHOW), (0, _SYNC), gmtoff=None)["offset_min"] is None


# ── the chrony comparison rides on status() (VIGIL-GPS-STRATUM1-2026-10-10) ────────────────────────
def test_status_carries_the_chrony_comparison_and_never_blocks_on_it(monkeypatch):
    """`status()` must stay a read-only, unprivileged call: the chrony block is whatever host_clock
    reports, including `available: False` on a timesyncd box, and is never a reason to fail."""
    import host_clock

    async def fake_run(*args, timeout=20):
        return 0, "NTP=yes\nNTPSynchronized=yes\nTimezone=UTC\nTimeUSec=now\n"

    async def fake_sources():
        return {
            "available": True,
            "sources": [{"name": "PPS", "mode": "refclock", "state": "selected", "offset_s": 3.6e-6}],
            "tracking": {"reference": "PPS"},
        }

    monkeypatch.setattr(clockcfg, "_run", fake_run)
    monkeypatch.setattr(host_clock, "read_sources", fake_sources)
    st = _go(clockcfg.status())
    assert st["chrony"]["available"] is True and st["chrony"]["sources"][0]["name"] == "PPS"
    assert st["chrony"]["tracking"]["reference"] == "PPS"
    assert st["synchronized"] is True  # the pre-existing fields are untouched


def test_an_unread_timesync_reports_no_server_list_rather_than_an_empty_one(monkeypatch):
    """API sweep, 2026-12-13, capture-host/clockcfg.py:73. `show` answered and `show-timesync` did not:
    nothing was read about servers, so both lists are None. An empty list would read as "none set"."""
    st = _status_with(monkeypatch, (0, _SHOW), (1, "Failed to connect to bus\n"))
    assert st["available"] is True
    assert st["servers"] is None and st["fallback"] is None, st
    assert st["server_active"] is None and st["poll_max_sec"] is None, st


def test_a_read_timesync_with_no_servers_reports_two_empty_lists(monkeypatch):
    """The control: the probe answered and named no server, so the empty lists are observed values."""
    st = _status_with(monkeypatch, (0, _SHOW), (0, ""))
    assert st["servers"] == [] and st["fallback"] == [], st
