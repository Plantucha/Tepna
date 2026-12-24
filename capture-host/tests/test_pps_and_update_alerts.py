# tepna-capture — tests/test_pps_and_update_alerts.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Two push alerts that did not exist (owner, 2026-11-03): the host clock leaving the GPS pulse, and the
box update failing twice in a row. Every notifier here is a stub; no test reaches a live topic."""

import alerts
import capture
from tests.test_capture_runners import _run, _stop_after
from tests import test_vigil_update as _tvu


# The update-script fixture and drivers, shared with test_vigil_update.py.
box = _tvu.box
_fail = _tvu._fail
_upd = _tvu._run


# ── the GPS-pulse watch, pure ────────────────────────────────────────────────────────────────────────
def _walk(refs, grace=600.0, sent=True):
    """Drive the watch over (t, reference) polls; latch every due alert as delivered when `sent`."""
    s, out = alerts.pps_watch_new(), []
    for t, ref in refs:
        s, due, mins = alerts.pps_watch_step(s, ref, t, grace)
        if due:
            out.append((t, due, round(mins, 2)))
            if sent:
                s = alerts.pps_watch_sent(s, due)
    return s, out


def test_a_host_that_never_saw_the_pulse_never_alerts():
    """No receiver, or the boot window before chrony locks: off the pulse for an hour is not news."""
    _, out = _walk([(t, None) for t in range(0, 3600, 120)] + [(3600, "192.0.2.1")])
    assert out == []


def test_the_loss_alerts_once_after_the_grace_and_the_return_names_the_minutes():
    refs = [(0, "PPS"), (120, "192.0.2.1"), (600, "192.0.2.1"), (720, "192.0.2.1"), (840, None), (1320, "PPS")]
    s, out = _walk(refs)
    assert out == [(720, "lost", 10.0), (1320, "back", 20.0)]
    assert s == {"armed": True, "lost_since": None, "back_at": None, "alerted": False}


def test_a_short_loss_inside_the_grace_says_nothing_and_resets():
    _, out = _walk([(0, "PPS"), (120, None), (600, "PPS"), (720, None), (1200, None), (1400, "PPS")])
    assert out == []


def test_an_undelivered_alert_stays_due_and_the_return_keeps_its_first_minute():
    s = alerts.pps_watch_new()
    s, due, _ = alerts.pps_watch_step(s, "PPS", 0)
    s, due, _ = alerts.pps_watch_step(s, None, 60, grace_sec=0)
    assert due == "lost"
    s, due, _ = alerts.pps_watch_step(s, None, 120, grace_sec=0)
    assert due == "lost", "a failed send must retry on the next poll"
    s = alerts.pps_watch_sent(s, "lost")
    s, due, _ = alerts.pps_watch_step(s, None, 180, grace_sec=0)
    assert due is None, "a delivered loss alert is not repeated"
    s, due, m1 = alerts.pps_watch_step(s, "PPS", 300)
    s, due, m2 = alerts.pps_watch_step(s, "PPS", 420)
    assert (due, m1, m2) == ("back", 4.0, 4.0)
    s, due, _ = alerts.pps_watch_step(s, None, 480)
    assert due is None and s["back_at"] is None and s["alerted"] is True


def test_the_alert_text_names_the_pulse_and_never_a_server():
    t, m = alerts.pps_alert_text("lost", 10.4, 2, "disciplined")
    assert t == "Tepna: host clock left the GPS pulse"
    assert "10 min" in m and "stratum 2" in m and "trust disciplined" in m
    _, m = alerts.pps_alert_text("lost", 10, None, None)
    assert "stratum unknown" in m and "trust unknown" in m
    t, m = alerts.pps_alert_text("back", 20.0, 1, "disciplined")
    assert t == "Tepna: host clock back on the GPS pulse" and "after 20 min" in m


# ── the GPS-pulse watch, wired into host_clock_poller ────────────────────────────────────────────────
class _N:
    def __init__(self, enabled=True, ok=True):
        self.enabled, self.ok, self.sent = enabled, ok, []

    async def send(self, title, message, **kw):
        self.sent.append(title)
        return self.ok


def _poll(monkeypatch, refs, notifier):
    seq = iter(refs)

    async def fake_state():
        ref = next(seq)
        return {"reference": ref, "stratum": 1 if ref == "PPS" else 2, "trust": "disciplined", "absolute_ok": True}

    monkeypatch.setattr(capture.host_clock, "read_state", fake_state)
    monkeypatch.setattr(capture, "_NOTIFIER", notifier)
    _stop_after(monkeypatch, len(refs))
    _run(capture.host_clock_poller({"time": {"pps_loss_alert_sec": 0}}, None))
    capture._STOP.clear()  # the stub sleep tripped it to end the loop; the next test starts clean


def test_the_poller_sends_the_loss_once_and_the_return(monkeypatch):
    n = _N()
    _poll(monkeypatch, ["PPS", None, None, "PPS", "PPS"], n)
    assert n.sent == ["Tepna: host clock left the GPS pulse", "Tepna: host clock back on the GPS pulse"]


def test_the_poller_retries_a_failed_send_on_the_next_poll(monkeypatch):
    n = _N(ok=False)
    _poll(monkeypatch, ["PPS", None, None], n)
    assert n.sent == ["Tepna: host clock left the GPS pulse"] * 2


def test_the_poller_latches_when_alerts_are_off(monkeypatch):
    n = _N(enabled=False, ok=False)
    _poll(monkeypatch, ["PPS", None, None], n)
    assert n.sent == ["Tepna: host clock left the GPS pulse"]


def test_the_poller_without_a_notifier_still_records_the_clock(monkeypatch):
    _poll(monkeypatch, ["PPS", None], None)
    assert capture.STATUS["host_clock"]["reference"] is None


# ── the update streak, pure + its CLI ────────────────────────────────────────────────────────────────
def test_the_update_streak_text_names_the_count_and_the_span():
    t, m = alerts.update_streak_text("lost", 2, 1000, 1000 + 3600 + 300)
    assert t == "Tepna: box update failing" and "failed 2 runs in a row" in m and "(1h5m)" in m
    _, m = alerts.update_streak_text("lost", 2, 0, 5000)
    assert "first at unknown (span unknown)" in m
    t, m = alerts.update_streak_text("back", 30, 1000, 1000 + 9 * 3600)
    assert t == "Tepna: box update recovered" and m == "The box update ran clean after 30 failed runs over 9h0m."
    _, m = alerts.update_streak_text("back", 0, 0, 5000)
    assert m == "The box update ran clean after a failing streak."


def _cfg(tmp_path, enabled=True):
    p = tmp_path / "config.yaml"
    p.write_text(f"alerts:\n  enabled: {str(enabled).lower()}\n  webhook_url: https://hook.invalid/topic\n")
    return str(p)


def test_update_streak_main_sends_one_alert_and_reports_delivery(tmp_path):
    sent = []

    async def ok(url, payload, headers=None):
        sent.append(payload["title"])
        return True

    async def bad(url, payload, headers=None):
        return False

    argv = ["update-streak", _cfg(tmp_path), "lost", "2", "1000"]
    assert alerts.update_streak_main(argv, _post=ok, now=5000) == 0
    assert sent == ["Tepna: box update failing"]
    assert alerts.update_streak_main(argv, _post=bad, now=5000) == 5


def test_update_streak_main_is_a_success_when_alerts_are_off_or_unconfigured(tmp_path):
    async def never(url, payload, headers=None):
        raise AssertionError("no post when alerts are off")

    assert alerts.update_streak_main(["update-streak", _cfg(tmp_path, False), "back", "2", "1"], _post=never) == 0
    assert (
        alerts.update_streak_main(["update-streak", str(tmp_path / "absent.yaml"), "back", "2", "1"], _post=never) == 0
    )


def test_update_streak_main_refuses_bad_arguments(tmp_path):
    c = _cfg(tmp_path)
    for argv in (
        [],
        ["nope", c, "lost", "2", "1"],
        ["update-streak", c, "maybe", "2", "1"],
        ["update-streak", c, "lost", "x", "1"],
    ):
        assert alerts.update_streak_main(argv) == 2


def test_the_default_clock_is_the_wall_clock(tmp_path):
    sent = []

    async def ok(url, payload, headers=None):
        sent.append(payload["message"])
        return True

    assert alerts.update_streak_main(["update-streak", _cfg(tmp_path), "back", "0", "0"], _post=ok) == 0
    assert sent and "after a failing streak" in sent[0]


# ── the update streak, wired into tepna-update.sh's EXIT trap ────────────────────────────────────────


def _calls(bx):
    p = bx["alert_calls"]
    return [ln.split()[1:] for ln in p.read_text().splitlines()] if p.exists() else []


def test_one_failure_sends_nothing_and_the_second_sends_one_alert(box, tmp_path):
    _fail(box, tmp_path)
    assert _calls(box) == []
    _fail(box, tmp_path)
    _fail(box, tmp_path)
    c = _calls(box)
    assert len(c) == 1 and c[0][:3] == ["update-streak", str(box["alert_cfg"]), "lost"] and c[0][3] == "2"
    assert (tmp_path / "update-fails.alerted").exists()


def test_the_first_clean_run_after_the_alert_sends_the_recovery_and_clears_the_latch(box, tmp_path):
    _fail(box, tmp_path)
    _fail(box, tmp_path)
    r = _upd(box)
    assert r.returncode == 0
    assert [c[2:4] for c in _calls(box)] == [["lost", "2"], ["back", "2"]]
    assert not (tmp_path / "update-fails.alerted").exists()
    _upd(box)
    assert len(_calls(box)) == 2, "a healthy run after the recovery sends nothing"


def test_a_recovery_after_a_single_failure_sends_nothing(box, tmp_path):
    _fail(box, tmp_path)
    _upd(box)
    assert _calls(box) == []


def test_a_failed_send_keeps_no_latch_so_the_next_run_retries(box, tmp_path):
    _fail(box, tmp_path)
    r = _upd(box, TEPNA_REPO_DIR=str(tmp_path / "nope"), FAKE_ALERT_EXIT="5")
    assert "could not send the update-streak alert (lost, exit 5)" in r.stderr
    assert not (tmp_path / "update-fails.alerted").exists()
    _fail(box, tmp_path)
    assert [c[2:4] for c in _calls(box)] == [["lost", "2"], ["lost", "3"]]


def test_a_failed_recovery_send_keeps_the_latch_and_retries_with_no_streak(box, tmp_path):
    _fail(box, tmp_path)
    _fail(box, tmp_path)
    r = _upd(box, FAKE_ALERT_EXIT="5")
    assert r.returncode == 0, "an alert must never fail the update"
    assert (tmp_path / "update-fails.alerted").exists()
    _upd(box)
    assert [c[2:5] for c in _calls(box)][-1] == ["back", "0", "0"]
    assert not (tmp_path / "update-fails.alerted").exists()


# ── exact text: every word of an alert is the contract (mutation gate, 2026-11-03) ────────────────────
def test_the_pps_alert_text_is_exact():
    assert alerts.pps_alert_text("lost", 10.6, 2, "disciplined") == (
        "Tepna: host clock left the GPS pulse",
        "The host clock has run without the GPS pulse (PPS) for 11 min. "
        "It now reads stratum 2, trust disciplined. "
        "Night timestamps stay consistent with each other. "
        "Absolute time is only as good as the fallback source.",
    )
    assert alerts.pps_alert_text("lost", 0.4, None, "") == (
        "Tepna: host clock left the GPS pulse",
        "The host clock has run without the GPS pulse (PPS) for 0 min. "
        "It now reads stratum unknown, trust unknown. "
        "Night timestamps stay consistent with each other. "
        "Absolute time is only as good as the fallback source.",
    )
    assert alerts.pps_alert_text("back", 20.0, 1, "disciplined") == (
        "Tepna: host clock back on the GPS pulse",
        "The host clock is back on the GPS pulse (PPS) after 20 min without it.",
    )


def test_the_update_streak_text_is_exact(monkeypatch):
    import time as _t

    monkeypatch.setattr(alerts._time, "localtime", _t.gmtime)
    assert alerts.update_streak_text("lost", 2, 3600, 3600 + 3900) == (
        "Tepna: box update failing",
        "The box update has failed 2 runs in a row, first at 1970-01-01 01:00 (1h5m). "
        "The daemon can run stale code until it recovers. Read journalctl -u tepna-update.",
    )
    assert alerts.update_streak_text("lost", 3, 1, 0)[1].startswith(
        "The box update has failed 3 runs in a row, first at 1970-01-01 00:00 (span unknown). "
    )
    assert alerts.update_streak_text("lost", 3, 1, 1)[1].startswith(
        "The box update has failed 3 runs in a row, first at 1970-01-01 00:00 (0h0m). "
    )
    assert alerts.update_streak_text("lost", 0, 1, 7200)[1].startswith(
        "The box update has failed 0 runs in a row, first at 1970-01-01 00:00 (span unknown). "
    )
    assert alerts.update_streak_text("back", 1, 1, 1 + 2 * 3600 + 59 * 60 + 59) == (
        "Tepna: box update recovered",
        "The box update ran clean after 1 failed runs over 2h59m.",
    )
    assert alerts.update_streak_text("back", 4, 10, 5) == (
        "Tepna: box update recovered",
        "The box update ran clean after a failing streak.",
    )
    assert alerts.update_streak_text("back", 4, 10, 10)[1] == "The box update ran clean after 4 failed runs over 0h0m."


def test_update_streak_main_posts_the_configured_url_title_and_message(tmp_path, monkeypatch):
    import time as _t

    monkeypatch.setattr(alerts._time, "localtime", _t.gmtime)
    monkeypatch.setattr(alerts._time, "time", lambda: 3600 + 120)
    got = []

    async def ok(url, payload, headers=None):
        got.append((url, payload.get("topic"), payload["title"], payload["message"]))
        return True

    assert alerts.update_streak_main(["update-streak", _cfg(tmp_path), "lost", "2", "3600"], _post=ok) == 0
    assert got == [
        (
            "https://hook.invalid/",
            "topic",
            "Tepna: box update failing",
            "The box update has failed 2 runs in a row, first at 1970-01-01 01:00 (0h2m). "
            "The daemon can run stale code until it recovers. Read journalctl -u tepna-update.",
        )
    ]


def test_update_streak_main_names_each_refusal(tmp_path, caplog):
    import logging

    c = _cfg(tmp_path)
    caplog.set_level(logging.WARNING)
    assert alerts.update_streak_main(["update-streak", c, "lost", "2", "1", "extra"]) == 2
    assert alerts.update_streak_main(["update-streak", c, "lost", "2"]) == 2
    assert alerts.update_streak_main(["update-streak", c, "lost", "2", "x"]) == 2
    assert [r.getMessage() for r in caplog.records] == [
        "alerts: usage: update-streak <config> lost|back <n> <first-epoch>",
        "alerts: usage: update-streak <config> lost|back <n> <first-epoch>",
        "alerts: update-streak needs integer <n> and <first-epoch>",
    ]


def test_update_streak_main_reads_an_empty_config_as_off_and_a_utf8_config_as_on(tmp_path):
    async def never(url, payload, headers=None):
        raise AssertionError("no post when alerts are off")

    (tmp_path / "empty.yaml").write_text("")
    assert (
        alerts.update_streak_main(["update-streak", str(tmp_path / "empty.yaml"), "back", "2", "1"], _post=never) == 0
    )
    (tmp_path / "noalerts.yaml").write_text("time: {}\n")
    assert (
        alerts.update_streak_main(["update-streak", str(tmp_path / "noalerts.yaml"), "back", "2", "1"], _post=never)
        == 0
    )
    (tmp_path / "utf8.yaml").write_text(
        "# müller\nalerts:\n  enabled: true\n  webhook_url: https://hook.invalid/t\n", encoding="utf-8"
    )
    sent = []

    async def ok(url, payload, headers=None):
        sent.append((url, payload.get("topic")))
        return True

    assert (
        alerts.update_streak_main(["update-streak", str(tmp_path / "utf8.yaml"), "back", "2", "1"], _post=ok, now=5)
        == 0
    )
    assert sent == [("https://hook.invalid/", "t")]


def test_update_streak_main_judges_at_the_given_now_not_the_wall_clock(tmp_path, monkeypatch):
    monkeypatch.setattr(alerts._time, "time", lambda: 10**9)
    got = []

    async def ok(url, payload, headers=None):
        got.append(payload["message"])
        return True

    argv = ["update-streak", _cfg(tmp_path), "back", "2", "3600"]
    assert alerts.update_streak_main(argv, _post=ok, now=3600 + 300) == 0
    assert got == ["The box update ran clean after 2 failed runs over 0h5m."]


def test_update_streak_main_reads_a_latin1_comment_as_bytes(tmp_path):
    """A config byte that is not UTF-8 fails the YAML read whatever the host locale: the same refusal."""

    async def never(url, payload, headers=None):
        raise AssertionError("no post from a config that does not read")

    p = tmp_path / "latin1.yaml"
    p.write_bytes(b"# m\xfcller\nalerts:\n  enabled: true\n  webhook_url: https://hook.invalid/t\n")
    assert alerts.update_streak_main(["update-streak", str(p), "back", "2", "1"], _post=never) == 3


def test_update_streak_main_refuses_a_config_it_cannot_read_as_a_mapping(tmp_path, caplog, monkeypatch):
    """A config that does not read leaves the alert state unknown, so it refuses and names the reason."""
    import logging

    async def never(url, payload, headers=None):
        raise AssertionError("no post from a config that does not read")

    caplog.set_level(logging.WARNING)
    (tmp_path / "list.yaml").write_text("- a\n")
    lst = ["update-streak", str(tmp_path / "list.yaml"), "back", "2", "1"]
    assert alerts.update_streak_main(lst, _post=never) == 3
    (tmp_path / "torn.yaml").write_text("alerts: [\n")
    torn = ["update-streak", str(tmp_path / "torn.yaml"), "back", "2", "1"]
    assert alerts.update_streak_main(torn, _post=never) == 3
    # A raiser whose text this test owns. It is here because a YAML error quotes the config path
    # itself, so only a reason this test chose can observe BOTH values the log line interpolates.
    import yaml

    def boom(_fh):
        raise RuntimeError("the probe reason")

    monkeypatch.setattr(yaml, "safe_load", boom)
    assert alerts.update_streak_main(torn, _post=never) == 3
    msgs = [r.getMessage() for r in caplog.records]
    assert len(msgs) == 3, msgs
    at = "alerts: the update-streak config at"
    assert msgs[0] == f"{at} {tmp_path / 'list.yaml'} holds list, not a mapping"
    assert msgs[1].startswith(f"{at} {tmp_path / 'torn.yaml'} does not read: ")
    assert msgs[2] == f"{at} {tmp_path / 'torn.yaml'} does not read: the probe reason"


def test_update_streak_main_reads_a_utf16_config_through_its_byte_order_mark(tmp_path):
    """Bytes in, so YAML reads the BOM and decodes UTF-16; a text-mode read under a UTF-8 locale fails."""
    sent = []

    async def ok(url, payload, headers=None):
        sent.append((url, payload.get("topic")))
        return True

    p = tmp_path / "utf16.yaml"
    p.write_text("alerts:\n  enabled: true\n  webhook_url: https://hook.invalid/t\n", encoding="utf-16")
    assert alerts.update_streak_main(["update-streak", str(p), "back", "2", "1"], _post=ok, now=5) == 0
    assert sent == [("https://hook.invalid/", "t")]


def test_update_streak_main_refuses_an_alerts_BLOCK_that_is_not_a_mapping(tmp_path, caplog):
    """The document-level check passes `alerts: "on"`, because that document IS a mapping. The nested
    block carried the same hazard in both directions. A truthy non-mapping raised `AttributeError`
    out of the function, and a falsy one read as "no alerting configured" and returned the 0 the
    caller latches on. Row `2026-11-08-update-streak-raises-on-a-nested-non-mapping-alerts-block`."""
    import logging

    async def never(url, payload, headers=None):
        raise AssertionError("no post from a config whose alerts block does not read")

    caplog.set_level(logging.WARNING)
    at = "alerts: the update-streak config at"
    for name, body, kind in (
        ("str.yaml", 'alerts: "on"\n', "str"),
        ("list.yaml", "alerts: []\n", "list"),
        ("int.yaml", "alerts: 0\n", "int"),
    ):
        p = tmp_path / name
        p.write_text(body)
        argv = ["update-streak", str(p), "back", "2", "1"]
        assert alerts.update_streak_main(argv, _post=never) == 3, f"{name} must refuse, not guess"
        assert caplog.records[-1].getMessage() == f"{at} {p} holds an alerts block of {kind}, not a mapping"
    assert len(caplog.records) == 3, [r.getMessage() for r in caplog.records]


def test_update_streak_main_still_reads_an_ABSENT_or_EMPTY_alerts_block_as_off(tmp_path):
    """CONTROL. Only an absent key, an explicit null and an empty mapping mean "none configured".
    Each of the three is a mapping or the absence of one, so none of them is the malformed block the
    test above refuses."""

    async def never(url, payload, headers=None):
        raise AssertionError("no post when alerts are off")

    for name, body in (("absent.yaml", "time: {}\n"), ("null.yaml", "alerts:\n"), ("empty.yaml", "alerts: {}\n")):
        p = tmp_path / name
        p.write_text(body)
        argv = ["update-streak", str(p), "back", "2", "1"]
        assert alerts.update_streak_main(argv, _post=never) == 0, f"{name} configures no alerting"


def test_a_streak_start_past_the_clock_range_reads_as_unknown():
    """`localtime` raised OverflowError on it, out of `update_streak_main` (read 15, F6)."""
    far = 10**20
    t, m = alerts.update_streak_text("lost", 2, far, 5000)
    assert t == "Tepna: box update failing" and "failed 2 runs in a row, first at unknown (span unknown)" in m
    t, m = alerts.update_streak_text("back", 2, far, far + 3600)
    assert (t, m) == ("Tepna: box update recovered", "The box update ran clean after a failing streak.")


def test_a_streak_start_in_range_keeps_its_text_exactly(monkeypatch):
    monkeypatch.setattr(alerts._time, "localtime", lambda s: alerts._time.gmtime(s))
    _, m = alerts.update_streak_text("lost", 2, 86400, 86400 + 3900)
    assert m.startswith("The box update has failed 2 runs in a row, first at 1970-01-02 00:00 (1h5m). ")
    _, m = alerts.update_streak_text("lost", 2, 86400, 86400 - 60)  # the clock stepped back past the start
    assert "first at 1970-01-02 00:00 (span unknown)" in m


def test_the_streak_cli_sends_the_alert_for_a_start_past_the_clock_range(tmp_path):
    sent = []

    async def post(url, payload, **kw):
        sent.append(payload["message"])
        return True

    argv = ["update-streak", str(_cfg(tmp_path)), "lost", "2", "9" * 20]
    assert alerts.update_streak_main(argv, _post=post, now=5000.0) == 0
    assert len(sent) == 1 and "first at unknown (span unknown)" in sent[0]
