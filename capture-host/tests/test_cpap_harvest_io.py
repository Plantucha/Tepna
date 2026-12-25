"""IO-path tests for cpap_harvest — the HTTP client, the nmcli shell-outs, and the harvest walk.

Everything here is mocked: no card, no NetworkManager, no network. These paths carry the failures that
actually hurt — a truncated download accepted as valid, a `.part` stub left behind, an association that
outlives its transfer, and the default route wandering onto a card that routes nowhere.
"""

import io
import os
import time
import subprocess
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cpap_harvest as ch  # noqa: E402


# ── helpers ─────────────────────────────────────────────────────────────────────────────────────────
class _Resp(io.BytesIO):
    """A fake HTTP response. It carries `headers` because the real client now reads Content-Length —
    the ez Share listing is ceil-rounded, so the declared length is the only exact size available and
    the completeness test prefers it. A double that omits what the caller reads tests the double."""

    def __init__(self, data, declared=None):
        super().__init__(data)
        # `declared=None` means "the server told us the truth" — the common case. Pass an explicit
        # value to model a server that declares something other than what it sends.
        self.headers = {"Content-Length": str(len(data) if declared is None else declared)}

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _urlopen(mapping, calls=None, declared=None):
    """Fake urlopen driven by a {substring: bytes|Exception} map.

    `declared` overrides the Content-Length the fake server announces. TRUNCATION IS declared > sent —
    a server that promises 2229 KB and delivers 1 KB. Without this the fake can only ever tell the
    truth about its own body, which is not a truncation at all."""

    def open_(url, timeout=None):
        if calls is not None:
            calls.append(url)
        for frag, val in mapping.items():
            if frag in url:
                if isinstance(val, Exception):
                    raise val
                # A tuple value is (body, declared_length) — a server that PROMISES one size and sends
                # another, i.e. a real truncation. Per-URL, so one file can lie while the rest do not.
                if isinstance(val, tuple):
                    return _Resp(val[0], val[1])
                return _Resp(val, declared)
        raise AssertionError(f"unexpected URL {url}")

    return open_


class _Proc:
    def __init__(self, rc=0, out="", err=""):
        self.returncode, self.stdout, self.stderr = rc, out, err


# ── EzShare._get ────────────────────────────────────────────────────────────────────────────────────
def test_get_retries_then_succeeds(monkeypatch):
    """The card drops requests under sustained load — a single failure must not end a 197-night run."""
    state = {"n": 0}

    def flaky(url, timeout=None):
        state["n"] += 1
        if state["n"] < 3:
            raise OSError("connection reset")
        return _Resp(b"ok")

    monkeypatch.setattr(ch.urllib.request, "urlopen", flaky)
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    assert ch.EzShare(retries=5)._get("http://x") == b"ok"
    assert state["n"] == 3


def test_get_gives_up_after_capped_retries(monkeypatch):
    """Bounded, always. An unbounded retry loop is a task that silently never returns."""
    monkeypatch.setattr(ch.urllib.request, "urlopen", _urlopen({"x": OSError("down")}))
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    with pytest.raises(RuntimeError, match="down"):
        ch.EzShare(retries=2)._get("http://x")


def test_retries_floor_is_one(monkeypatch):
    calls = []
    monkeypatch.setattr(ch.urllib.request, "urlopen", _urlopen({"x": OSError("no")}, calls))
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    with pytest.raises(RuntimeError):
        ch.EzShare(retries=0)._get("http://x")
    assert len(calls) == 1  # 0 -> 1, never zero attempts


def test_listing_decodes_and_filters(monkeypatch):
    html = (
        '   2026- 7-26    6:42:26         105KB  <a href="download?file=STR.EDF"> STR.EDF</a>\n'
        '   2026- 7-26    6:42:26           1KB  <a href="download?file=EZSHARE.CFG"> ezshare.cfg</a>'
    )
    monkeypatch.setattr(ch.urllib.request, "urlopen", _urlopen({"dir": html.encode()}))
    rows = ch.EzShare().listing()
    assert [r["name"] for r in rows] == ["STR.EDF"]  # ignore list applied


# ── EzShare.fetch ───────────────────────────────────────────────────────────────────────────────────
def test_fetch_writes_via_part_and_renames(tmp_path, monkeypatch):
    """A crash mid-write must not leave a truncated file that skip-if-present would later accept."""
    monkeypatch.setattr(ch.urllib.request, "urlopen", _urlopen({"download": b"A" * 2048}))
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    e = {"name": "STR.EDF", "size": "2KB", "href": "download?file=STR.EDF"}
    path, n = ch.EzShare().fetch(e, str(tmp_path))
    assert os.path.basename(path) == "STR.edf"  # lowercased on the way to disk
    assert n == 2048
    assert not list(tmp_path.glob("*.part"))  # temp cleaned up by the rename


def test_fetch_flags_a_short_read(tmp_path, monkeypatch):
    # The server PROMISES a 2229 KB file and delivers 1 KB — that is what a truncation is.
    monkeypatch.setattr(ch.urllib.request, "urlopen", _urlopen({"download": b"A" * 1024}, declared=2229 * 1024))
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    e = {"name": "BRP.edf", "size": "2229KB", "href": "download?file=B"}
    # `fetch` used to os.replace the truncated body to its FINAL name and merely return short=True —
    # at which point skip-if-present saw a plausible file and never came back for it. It now raises
    # without renaming, so the destination stays absent and the next run re-fetches
    # (CAPTURE-HOST-DEEP-AUDIT §C5).
    with pytest.raises(ch.ShortRead):
        ch.EzShare().fetch(e, str(tmp_path))
    assert not os.path.exists(str(tmp_path / "BRP.edf")), "a truncated body must not take the real name"
    assert os.path.exists(str(tmp_path / "BRP.edf.part")), "and the partial stays for evidence"
    assert ch.should_fetch(e, str(tmp_path / "BRP.edf")), "so the next run fetches it again"


# ── EzShare.fetch · the HEAD that promotes a complete `.part`, and the short-read refusal ─────────
class _Head:
    """A fake HEAD reply. `length=None` is a card that declares no Content-Length at all."""

    def __init__(self, length):
        self.headers = {} if length is None else {"Content-Length": length}

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _head_card(monkeypatch, tmp_path, part, head_length, body=b"B" * 7):
    """A `.part` of `part` bytes beside an absent destination (None: no `.part`), a HEAD that
    declares `head_length`, and a GET that sends `body` and declares its true length. It returns the
    client, the requests it saw and the sleeps it took."""
    if part is not None:
        (tmp_path / "STR.edf.part").write_bytes(part)
    seen = {"heads": [], "gets": []}

    def open_(req, timeout=None):
        if isinstance(req, ch.urllib.request.Request):
            seen["heads"].append((req.full_url, req.get_method(), timeout))
            return _Head(head_length)
        seen["gets"].append((req, timeout))
        return _Resp(body)

    sleeps = []
    monkeypatch.setattr(ch.urllib.request, "urlopen", open_)
    monkeypatch.setattr(ch.time, "sleep", sleeps.append)
    return ch.EzShare(base="http://card", timeout=7.5, delay=0.25), seen, sleeps


_STR = {"name": "STR.EDF", "size": "", "href": "download?file=STR.EDF"}


def test_fetch_promotes_a_part_whose_length_the_head_declares(tmp_path, monkeypatch):
    """A `.part` of exactly the declared length takes the real name with no GET. The HEAD goes to the
    joined URL, with the client's own timeout. One byte is a length, so `> 0` and not `> 1`."""
    es, seen, _ = _head_card(monkeypatch, tmp_path, b"A", "1")
    path, n = es.fetch(dict(_STR), str(tmp_path))
    assert (path, n) == (str(tmp_path / "STR.edf"), 1)
    assert seen["heads"] == [("http://card/download?file=STR.EDF", "HEAD", 7.5)]
    assert seen["gets"] == [], "a promoted part is not downloaded again"


def test_fetch_downloads_when_the_head_declares_no_length(tmp_path, monkeypatch):
    """No Content-Length is no declared length, not a length of one byte. The body is downloaded,
    and the client waits its own delay after the write."""
    es, seen, sleeps = _head_card(monkeypatch, tmp_path, b"A", None)
    path, n = es.fetch(dict(_STR), str(tmp_path))
    assert n == 7 and (tmp_path / "STR.edf").read_bytes() == b"B" * 7
    assert seen["gets"] == [("http://card/download?file=STR.EDF", 7.5)]
    assert sleeps == [0.25]


def test_fetch_does_not_promote_an_empty_part_against_a_zero_length(tmp_path, monkeypatch):
    """A HEAD that declares 0 bytes promotes nothing, even over an empty `.part`."""
    es, seen, _ = _head_card(monkeypatch, tmp_path, b"", "0")
    path, n = es.fetch(dict(_STR), str(tmp_path))
    assert n == 7 and len(seen["gets"]) == 1


def test_a_short_read_names_the_listed_size_and_waits(tmp_path, monkeypatch):
    """With no declared length the listing decides, and the refusal names the listed size. The
    client waits its delay before it raises."""
    es, _, sleeps = _head_card(monkeypatch, tmp_path, None, None, body=b"B" * 1024)
    monkeypatch.setattr(ch.urllib.request, "urlopen", _urlopen({"download": b"B" * 1024}, declared=0))
    e = {"name": "STR.EDF", "size": "5KB", "href": "download?file=STR.EDF"}
    with pytest.raises(ch.ShortRead) as ex:
        es.fetch(e, str(tmp_path))
    assert str(ex.value).startswith("STR.EDF: declared 5KB, got 1024 bytes")
    assert sleeps == [0.25]


def test_a_short_read_with_no_size_at_all_says_so(tmp_path, monkeypatch):
    """No declared length and no listed size: an empty body is short, and the size reads `?`."""
    es, _, _ = _head_card(monkeypatch, tmp_path, None, None)
    monkeypatch.setattr(ch.urllib.request, "urlopen", _urlopen({"download": b""}, declared=0))
    with pytest.raises(ch.ShortRead) as ex:
        es.fetch({"name": "STR.EDF", "href": "download?file=STR.EDF"}, str(tmp_path))
    assert str(ex.value).startswith("STR.EDF: declared ?, got 0 bytes")


def test_the_declared_length_outranks_the_listed_size(tmp_path, monkeypatch):
    """The listing says 1KB and 1024 bytes came, but the card declared 2048: the body is short."""
    es, _, _ = _head_card(monkeypatch, tmp_path, None, None)
    monkeypatch.setattr(ch.urllib.request, "urlopen", _urlopen({"download": b"B" * 1024}, declared=2048))
    e = {"name": "STR.EDF", "size": "1KB", "href": "download?file=STR.EDF"}
    assert not ch.short_read(e, 1024, None), "CONTROL: the listing alone reads it complete"
    with pytest.raises(ch.ShortRead, match="declared 2048, got 1024 bytes"):
        es.fetch(e, str(tmp_path))


# ── nmcli shell-outs ────────────────────────────────────────────────────────────────────────────────
def test_nmcli_success_and_failure(monkeypatch):
    monkeypatch.setattr(ch.subprocess, "run", lambda *a, **k: _Proc(0))
    assert ch._nmcli(["connection", "up", "p"], 5) is True
    monkeypatch.setattr(ch.subprocess, "run", lambda *a, **k: _Proc(4, err="not an active connection"))
    assert ch._nmcli(["connection", "down", "p"], 5) is False


@pytest.mark.parametrize(
    "exc",
    [
        FileNotFoundError("nmcli"),
        subprocess.TimeoutExpired(cmd="nmcli", timeout=5),
        RuntimeError("dbus went away"),
    ],
)
def test_nmcli_never_raises(monkeypatch, exc):
    """Association is best-effort. It must never be the thing that kills the harvest task."""

    def boom(*a, **k):
        raise exc

    monkeypatch.setattr(ch.subprocess, "run", boom)
    assert ch._nmcli(["connection", "up", "p"], 5) is False


def test_wifi_down_delegates(monkeypatch):
    seen = []
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    monkeypatch.setattr(ch, "_nmcli", lambda a, t: seen.append(a) or True)
    assert ch.wifi_down("ezshare") is True
    assert seen[0][:2] == ["connection", "down"]


def test_harden_profile_sets_every_safety_key(monkeypatch):
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    """These four keys ARE the ethernet guarantee. Losing ipv4.never-default blackholes the box's
    routing; losing ignore-auto-dns breaks name resolution with routing untouched."""
    seen = []
    monkeypatch.setattr(ch, "_nmcli", lambda a, t: seen.append(a) or True)
    assert ch.harden_profile("ezshare") is True
    flat = " ".join(seen[0])
    for k, v in (
        ("ipv4.never-default", "yes"),
        ("ipv4.ignore-auto-dns", "yes"),
        ("ipv6.method", "disabled"),
        ("connection.autoconnect", "no"),
    ):
        assert f"{k} {v}" in flat


# ── default route guard ─────────────────────────────────────────────────────────────────────────────
def test_default_route_dev_parses(monkeypatch):
    monkeypatch.setattr(
        ch.subprocess,
        "run",
        lambda *a, **k: _Proc(0, "default via 192.168.0.1 dev enp9s0 proto dhcp src 192.168.0.57 metric 100\n"),
    )
    assert ch.default_route_dev() == "enp9s0"


def test_default_route_dev_none_when_absent_or_broken(monkeypatch):
    monkeypatch.setattr(ch.subprocess, "run", lambda *a, **k: _Proc(0, ""))
    assert ch.default_route_dev() is None

    def boom(*a, **k):
        raise OSError("no ip(8)")

    monkeypatch.setattr(ch.subprocess, "run", boom)
    assert ch.default_route_dev() is None  # a probe failure is never fatal


def test_wifi_up_succeeds_when_route_unchanged(monkeypatch):
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    monkeypatch.setattr(ch, "harden_profile", lambda p: True)
    monkeypatch.setattr(ch, "_nmcli", lambda a, t: True)
    monkeypatch.setattr(ch, "default_route_dev", lambda: "enp9s0")
    assert ch.wifi_up("ezshare", guard_dev="enp9s0") is True


def test_wifi_up_tears_down_if_the_card_steals_the_default_route(monkeypatch):
    """THE ethernet guarantee. If the card takes the default route it is torn down immediately and the
    day is skipped — a routeless default blackholes SSH, the served monitor and the NAS pull."""
    downs = []
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    monkeypatch.setattr(ch, "harden_profile", lambda p: True)
    monkeypatch.setattr(ch, "_nmcli", lambda a, t: True)
    monkeypatch.setattr(ch, "default_route_dev", lambda: "wlp10s0")  # moved onto the card
    monkeypatch.setattr(ch, "wifi_down", lambda p, timeout=30.0, iface=None: downs.append(p) or True)
    assert ch.wifi_up("ezshare", guard_dev="enp9s0") is False
    assert downs == ["ezshare"]  # and it did not leave it associated


def test_wifi_up_also_fails_if_the_route_vanishes(monkeypatch):
    downs = []
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    monkeypatch.setattr(ch, "harden_profile", lambda p: True)
    monkeypatch.setattr(ch, "_nmcli", lambda a, t: True)
    monkeypatch.setattr(ch, "default_route_dev", lambda: None)
    monkeypatch.setattr(ch, "wifi_down", lambda p, timeout=30.0, iface=None: downs.append(p) or True)
    assert ch.wifi_up("ezshare", guard_dev="enp9s0") is False
    assert downs == ["ezshare"]


def test_wifi_up_without_a_guard_skips_the_check(monkeypatch):
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    monkeypatch.setattr(ch, "harden_profile", lambda p: True)
    monkeypatch.setattr(ch, "_nmcli", lambda a, t: True)
    monkeypatch.setattr(ch, "default_route_dev", lambda: (_ for _ in ()).throw(AssertionError("probed")))
    assert ch.wifi_up("ezshare", guard_dev=None) is True


def test_wifi_up_false_when_the_profile_will_not_come_up(monkeypatch):
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    monkeypatch.setattr(ch, "harden_profile", lambda p: True)
    monkeypatch.setattr(ch, "_nmcli", lambda a, t: False)
    assert ch.wifi_up("ezshare", guard_dev="enp9s0") is False


# ── harvest walk ────────────────────────────────────────────────────────────────────────────────────
ROOT = (
    '   2026- 7-26    6:42:26         105KB  <a href="download?file=STR.EDF"> STR.EDF</a>\n'
    '   2026- 7-26   17: 0: 0         &lt;DIR&gt;   <a href="dir?dir=A:%5CSETTINGS"> SETTINGS</a>\n'
    '   2026- 7-26   17: 0: 0         &lt;DIR&gt;   <a href="dir?dir=A:%5CDATALOG"> DATALOG</a>\n'
)
SETTINGS = '   2026- 7-26    6:42:26           1KB  <a href="download?file=CS.JSON"> CurrentSettings.json</a>\n'
DATALOG = (
    '   2026- 7-26   17: 0: 0         &lt;DIR&gt;   <a href="dir?dir=A:%5CD%5C20260725"> 20260725</a>\n'
    '   2026- 7-26   17: 0: 0         &lt;DIR&gt;   <a href="dir?dir=A:%5CD%5C20260724"> 20260724</a>\n'
    '   2026- 7-26   17: 0: 0         &lt;DIR&gt;   <a href="dir?dir=A:%5CD%5CSYS"> NOTANIGHT</a>\n'
)
NIGHT = '   2026- 7-26   10:10:58        2229KB  <a href="download?file=BRP.EDF"> 20260725_BRP.edf</a>\n'


def _card(monkeypatch, night_body=NIGHT, brp=b"B" * (2229 * 1024), brp_declared=None):
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    monkeypatch.setattr(
        ch.urllib.request,
        "urlopen",
        _urlopen(
            {
                "dir?dir=A:%5CSETTINGS": SETTINGS.encode(),
                "dir?dir=A:%5CDATALOG": DATALOG.encode(),
                "20260725": night_body.encode(),
                "20260724": night_body.encode(),
                "dir?dir=A:": ROOT.encode(),
                "download?file=STR.EDF": b"S" * (105 * 1024),
                "download?file=CS.JSON": b"C" * 1024,
                "download?file=BRP.EDF": brp if brp_declared is None else (brp, brp_declared),
            }
        ),
    )


def test_harvest_mirrors_the_native_layout(tmp_path, monkeypatch):
    _card(monkeypatch)
    st = ch.harvest(str(tmp_path), nights={"20260725"})
    assert (tmp_path / "STR.edf").exists()  # lowercased
    assert (tmp_path / "SETTINGS" / "CurrentSettings.json").exists()
    assert (tmp_path / "DATALOG" / "20260725" / "20260725_BRP.edf").exists()
    assert not (tmp_path / "DATALOG" / "20260724").exists()  # night filter honoured
    assert not (tmp_path / "DATALOG" / "NOTANIGHT").exists()  # non-YYYYMMDD dir ignored
    assert st["nights"] == 1 and st["nights_on_card"] == 2
    assert st["files"] == 3 and not st["short"] and not st["errors"]


def test_harvest_skips_what_is_already_on_disk(tmp_path, monkeypatch):
    _card(monkeypatch)
    ch.harvest(str(tmp_path), nights={"20260725"})
    st = ch.harvest(str(tmp_path), nights={"20260725"})  # steady state
    assert st["files"] == 0 and st["skipped"] == 3


def test_harvest_records_short_reads_without_aborting(tmp_path, monkeypatch):
    # The card PROMISES 2229 KB and delivers 1 KB — the shape of a real truncation. (Declaring the
    # short length instead would be a server telling the truth about a small file, which is not one.)
    _card(monkeypatch, brp=b"B" * 1024, brp_declared=2229 * 1024)
    st = ch.harvest(str(tmp_path), nights={"20260725"})
    assert len(st["short"]) == 1 and "BRP" in st["short"][0]
    # 2, not 3: a truncated body is no longer COUNTED as a fetched file, because it is no longer
    # written under its real name (CAPTURE-HOST-DEEP-AUDIT §C5). The others still landed.
    assert st["files"] == 2
    assert st["errors"] == [], "a short read is its own diagnostic, not a transport error"


def test_harvest_one_bad_file_does_not_end_the_run(tmp_path, monkeypatch):
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    monkeypatch.setattr(
        ch.urllib.request,
        "urlopen",
        _urlopen(
            {
                "dir?dir=A:%5CSETTINGS": SETTINGS.encode(),
                "dir?dir=A:%5CDATALOG": DATALOG.encode(),
                "20260725": NIGHT.encode(),
                "dir?dir=A:": ROOT.encode(),
                "download?file=STR.EDF": OSError("card hiccup"),
                "download?file=CS.JSON": b"C" * 1024,
                "download?file=BRP.EDF": b"B" * (2229 * 1024),
            }
        ),
    )
    st = ch.harvest(str(tmp_path), nights={"20260725"}, retries=1)
    assert len(st["errors"]) == 1 and "STR.EDF" in st["errors"][0]
    assert (tmp_path / "DATALOG" / "20260725" / "20260725_BRP.edf").exists()


def test_harvest_stops_cleanly_at_the_deadline(tmp_path, monkeypatch):
    """A truncated run is fine — tomorrow's skip-if-present resumes it. A run that never returns is not."""
    _card(monkeypatch)
    monkeypatch.setattr(ch.time, "monotonic", lambda: 1e9)  # already past any deadline
    st = ch.harvest(str(tmp_path), deadline=0.0)
    assert st["partial"] is True and st["files"] == 0


def test_harvest_pulls_every_night_when_none_specified(tmp_path, monkeypatch):
    _card(monkeypatch)
    st = ch.harvest(str(tmp_path))
    assert st["nights"] == 2


def test_should_fetch_keeps_a_present_file_of_unknown_size(tmp_path):
    """The listing occasionally reports no size. Re-downloading a file we already hold on that basis
    would make every run a full 492 MB backfill, so an unknown size means keep what is on disk."""
    p = tmp_path / "x.edf"
    p.write_bytes(b"abc")
    assert ch.should_fetch({"name": "x.edf", "size": ""}, str(p)) is False


def test_harvest_stops_between_nights_when_the_deadline_lands_mid_walk(tmp_path, monkeypatch):
    """The deadline is checked per night as well as per file, so a long backfill gives up cleanly at a
    night boundary instead of running past its cap."""
    _card(monkeypatch)
    calls = {"n": 0}

    def clock():  # trip only after the walk reaches the nights
        calls["n"] += 1
        return 0.0 if calls["n"] <= 8 else 1e9

    monkeypatch.setattr(ch.time, "monotonic", clock)
    st = ch.harvest(str(tmp_path), deadline=1.0)
    assert st["partial"] is True
    assert st["nights"] < 2  # gave up at a night boundary, not mid-file


# ── wpa_supplicant backend (server boxes have no NetworkManager) ────────────────────────────────────
def _sh_spy(monkeypatch, results=None):
    """Record every shelled command; `results` maps a substring -> (rc, out)."""
    calls = []

    def fake(argv, timeout, sudo=False, quiet=False):
        calls.append((" ".join(argv), sudo))
        for frag, rv in (results or {}).items():
            if frag in " ".join(argv):
                return rv
        return (0, "")

    monkeypatch.setattr(ch, "_sh", fake)
    return calls


def test_backend_is_probed_not_assumed(monkeypatch):
    """The first cut assumed nmcli and would have failed nightly on the appliance, which runs
    netplan/systemd-networkd with no NetworkManager at all."""
    monkeypatch.setattr(ch.shutil if hasattr(ch, "shutil") else ch, "__name__", ch.__name__)
    import shutil

    monkeypatch.setattr(shutil, "which", lambda c: "/usr/bin/nmcli" if c == "nmcli" else None)
    assert ch.backend() == "nmcli"
    monkeypatch.setattr(shutil, "which", lambda c: None)
    assert ch.backend() == "wpa"


def _assoc(monkeypatch, answer):
    """Pin the /sys association verdict for a `_wpa_up` test.

    `_wpa_up` consults `associated()` FIRST and falls back to `wpa_cli` ONLY when that answers None —
    deliberately, so a definite verdict is never overridden. A test that leaves this to the host is
    therefore asking the machine it runs on which branch it covers, and the two machines disagree:

        CI / dev box   no wlp1s0 at all      -> associated() None  -> the wpa_cli FALLBACK runs
        the vigil box  wlp1s0 exists, down   -> associated() False -> no fallback, _wpa_up returns False

    So `..._installs_an_address_but_NEVER_a_route` and `..._psk_conf_cannot_be_unlinked` asserted True
    and passed for years on CI while covering the fallback, then failed the first time they ran on the
    box this code ships to (2026-07-29, 2 failed / 1644 passed). The /sys primary was never covered
    there at all. Pin it, and each test asserts its own subject on the branch it names."""
    monkeypatch.setattr(ch, "associated", lambda *_a, **_k: answer)


def test_wpa_up_installs_an_address_but_NEVER_a_route(monkeypatch):
    """THE guarantee, structurally: the card routes nowhere, so the wpa path assigns a static on-link
    address and runs no DHCP client. There is no route to suppress and nothing to talk us into one."""
    calls = _sh_spy(monkeypatch, {"wpa_cli": (0, "wpa_state=COMPLETED\n")})
    _assoc(monkeypatch, True)
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    assert ch._wpa_up("wlp1s0", "ez Share", "88888888", "192.168.4.2/24", 10) is True
    flat = [c for c, _ in calls]
    assert any("ip addr add 192.168.4.2/24 dev wlp1s0" in c for c in flat)
    assert not any("ip route" in c for c in flat), flat
    assert not any("dhclient" in c or "dhcpcd" in c for c in flat), flat
    assert all(sudo for c, sudo in calls if c.startswith(("ip ", "wpa_")))


def test_wpa_up_gives_up_and_tears_down_if_it_never_associates(monkeypatch):
    """Bounded: a card that is powered off must cost one timeout, not a hung task."""
    _sh_spy(monkeypatch, {"wpa_cli": (0, "wpa_state=SCANNING\n")})
    _assoc(monkeypatch, None)  # /sys cannot tell; the fallback says SCANNING
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    t = iter([0.0, 0.0, 99.0, 99.0, 99.0, 99.0])
    monkeypatch.setattr(ch.time, "monotonic", lambda: next(t, 99.0))
    downs = []
    monkeypatch.setattr(ch, "_wpa_down", lambda i, root=None: downs.append(i) or True)
    assert ch._wpa_up("wlp1s0", "s", "p", "192.168.4.2/24", 5) is False
    assert downs == ["wlp1s0"]


def _never_associates(monkeypatch):
    """/sys says "no carrier" and the clock passes the deadline after one poll. Without both, the test
    reads the host's own interface and waits 5 s of real time."""
    _assoc(monkeypatch, False)
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    t = iter([0.0, 0.0])
    monkeypatch.setattr(ch.time, "monotonic", lambda: next(t, 99.0))


def test_wpa_up_false_when_the_supplicant_will_not_start(monkeypatch):
    _sh_spy(monkeypatch, {"wpa_supplicant": (127, "not installed")})
    _never_associates(monkeypatch)
    assert ch._wpa_up("wlp1s0", "s", "p", "192.168.4.2/24", 5) is False


def test_our_supplicant_never_shares_the_system_daemons_control_directory():
    """/run/wpa_supplicant belongs to the packaged wpa_supplicant.service, which is ACTIVE on the vigil
    box (systemd-networkd, no NetworkManager — the branch backend() selects). Sharing it made our
    `wpa_supplicant -B` exit 255 the instant it tried to own a socket there: "Successfully initialized
    wpa_supplicant", then gone. Observed on real hardware 2026-07-27; the harvest could never bring the
    card up on a stock box and blamed the PROFILE for it."""
    # The INTENT is unchanged — never share the packaged supplicant's socket directory — but the
    # ctrl_interface is now a PARAMETER rather than a baked-in constant: the directory is probed per
    # call, because a path chosen at import time turned out to be one the daemon could not write under
    # ProtectSystem=strict. So assert on the template's shape and on a RENDERED config.
    assert ch._wpa_dir() != "/run/wpa_supplicant"
    assert "ctrl_interface={ctrl}" in ch._WPA_CONF, "the control dir must be injectable, not fixed"
    rendered = ch._WPA_CONF.format(ctrl=ch._wpa_dir(), ssid="s", psk="p")
    assert f"ctrl_interface={ch._wpa_dir()}" in rendered
    assert "/run/wpa_supplicant" not in rendered


def test_every_wpa_cli_call_is_pinned_to_our_own_control_directory(monkeypatch):
    """A bare `wpa_cli -i <iface>` resolves through /run/wpa_supplicant — the SYSTEM daemon's sockets.
    The status poll therefore interrogated the wrong supplicant, and `_wpa_down`'s `terminate` would
    have KILLED the box's own wpa_supplicant. Harmless on this box only because its uplink is wired;
    on a Wi-Fi box the CPAP teardown would have taken the network down with it."""
    calls = _sh_spy(monkeypatch, {"wpa_cli": (0, "wpa_state=COMPLETED\n")})
    _assoc(monkeypatch, None)  # this test is ABOUT the wpa_cli calls, so drive the fallback
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    ch._wpa_up("wlp1s0", "ez Share", "88888888", "192.168.4.2/24", 10)
    ch._wpa_down("wlp1s0")
    cli = [c for c, _ in calls if c.startswith("wpa_cli")]
    assert cli, "expected wpa_cli calls"
    for c in cli:
        assert "-p " in c, f"unpinned wpa_cli would hit the system daemon: {c}"
    # the destructive one specifically
    assert any("terminate" in c and "-p " in c for c in cli)


def test_a_supplicant_that_will_not_start_tears_down_and_says_why(monkeypatch, caplog):
    """The surfaced reason used to name the profile — the one thing that was never wrong. Same
    mis-aimed-reason defect CAPTURE-HOST-DEEP-AUDIT §E5 fixed once, arriving by another route."""
    import logging

    _sh_spy(monkeypatch, {"wpa_supplicant": (255, "Successfully initialized wpa_supplicant")})
    _never_associates(monkeypatch)
    downs = []
    monkeypatch.setattr(ch, "_wpa_down", lambda i, root=None: downs.append(i) or True)
    with caplog.at_level(logging.WARNING):
        assert ch._wpa_up("wlp1s0", "s", "p", "192.168.4.2/24", 5) is False
    assert downs == ["wlp1s0"], "a supplicant that half-started must still be torn down"
    msg = " ".join(r.getMessage() for r in caplog.records)
    assert "rc=255" in msg and "wlp1s0" in msg


def test_wpa_down_flushes_before_killing_the_supplicant(monkeypatch):
    """Address first, so nothing can route over a half-torn link."""
    calls = _sh_spy(monkeypatch)
    assert ch._wpa_down("wlp1s0") is True
    flat = [c for c, _ in calls]
    assert flat[0].startswith("ip addr flush")
    assert any("terminate" in c for c in flat) and any("link set wlp1s0 down" in c for c in flat)


def test_harden_profile_is_a_noop_on_the_wpa_backend(monkeypatch):
    """Nothing to harden: no route is installed and no DHCP client runs."""
    monkeypatch.setattr(ch, "backend", lambda: "wpa")
    monkeypatch.setattr(ch, "_nmcli", lambda a, t: pytest.fail("must not touch nmcli on the wpa backend"))
    assert ch.harden_profile("ezshare") is True


def test_wifi_up_and_down_route_to_the_wpa_backend(monkeypatch, tmp_path):
    monkeypatch.setattr(ch, "backend", lambda: "wpa")
    monkeypatch.setattr(ch, "default_route_dev", lambda: "eno1")
    # A stand-in /sys/class/net. `wifi_up` now refuses an interface the box does not have
    # (CAPTURE-HOST-DEEP-AUDIT §E5), so the fixture has to say the interface exists.
    (tmp_path / "wlp1s0").mkdir()
    monkeypatch.setattr(ch, "SYS_NET", str(tmp_path))
    seen = {}
    monkeypatch.setattr(ch, "_wpa_up", lambda i, s, p, a, t, root=None: (seen.update(up=i), True)[1])
    monkeypatch.setattr(ch, "_wpa_down", lambda i, root=None: (seen.update(down=i), True)[1])
    assert ch.wifi_up("ezshare", guard_dev="eno1", iface="wlp1s0") is True
    assert ch.wifi_down("ezshare", iface="wlp1s0") is True
    assert seen == {"up": "wlp1s0", "down": "wlp1s0"}


def test_wifi_up_refuses_an_interface_the_box_does_not_have(monkeypatch, tmp_path, caplog):
    """§E5. `WPA_IFACE` was a module constant with no config key, and `backend()` returns `wpa`
    whenever nmcli is absent — which this module's own comment says is precisely the vigil box. On that
    branch `profile` is DEAD, yet the failure surfaced as "Wi-Fi profile 'ezshare' would not come up
    safely", naming the one setting that branch never reads:

        nmcli on PATH? None -> backend() = wpa ; WPA_IFACE = wlp1s0 ; host has wlp10s0
        LOG WARNING: cpap: sudo -n ip link -> rc=1 Cannot find device "wlp1s0"
    """
    monkeypatch.setattr(ch, "backend", lambda: "wpa")
    monkeypatch.setattr(ch, "SYS_NET", str(tmp_path))  # no interfaces at all
    called = []
    monkeypatch.setattr(ch, "_wpa_up", lambda *a: called.append(a) or True)
    with caplog.at_level("ERROR"):
        assert ch.wifi_up("ezshare", iface="wlp1s0") is False
    assert not called, "it must not shell out to `ip link` for an interface that does not exist"
    msg = " ".join(r.getMessage() for r in caplog.records)
    assert "wlp1s0" in msg, "the reason must name the interface it could not find"
    assert "wifi_iface" in msg, "and the setting that actually fixes it"
    # It may MENTION wifi_profile — to say it is not consulted, which is the useful thing to tell an
    # operator whose config documents it as the only Wi-Fi knob. What it must not do is blame it.
    assert "would not come up safely" not in msg


def test_the_default_wifi_interface_is_discovered_not_a_literal(monkeypatch, tmp_path):
    (tmp_path / "lo").mkdir()
    (tmp_path / "eno1").mkdir()
    (tmp_path / "wlp10s0").mkdir()
    monkeypatch.setattr(ch, "SYS_NET", str(tmp_path))
    assert ch.default_wifi_iface() == "wlp10s0"
    monkeypatch.setattr(ch, "SYS_NET", str(tmp_path / "nope"))
    assert ch.default_wifi_iface() == ch.WPA_IFACE, "falls back rather than raising"


def test_sh_never_raises(monkeypatch):
    for exc, rc in (
        (FileNotFoundError("x"), 127),
        (subprocess.TimeoutExpired(cmd="x", timeout=1), 124),
        (RuntimeError("boom"), 1),
    ):

        def boom(*a, **k):
            raise exc

        monkeypatch.setattr(ch.subprocess, "run", boom)
        assert ch._sh(["x"], 5)[0] == rc


def test_wpa_up_still_returns_when_the_psk_conf_cannot_be_unlinked(monkeypatch):
    """Cleanup of the temp conf is best-effort — a read-only /tmp must not mask a successful
    association, and must not raise into the harvest task."""
    _sh_spy(monkeypatch, {"wpa_cli": (0, "wpa_state=COMPLETED\n")})
    _assoc(monkeypatch, True)
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    monkeypatch.setattr(ch.os, "unlink", lambda *_a, **_k: (_ for _ in ()).throw(OSError("EROFS")))
    assert ch._wpa_up("wlp1s0", "s", "p", "192.168.4.2/24", 10) is True


def test_wifi_up_false_when_the_wpa_backend_cannot_associate(tmp_path, monkeypatch):
    """⚠️ SYS_NET is redirected on purpose. The wpa path first checks that the interface EXISTS under
    /sys/class/net, so against the real one this test took whichever branch the host happened to
    provide — reaching `_wpa_up` on a dev box with a wlan device and returning at the
    interface-missing guard in CI. It passed either way while covering different code, which is how an
    environment dependency hides inside a green suite."""
    net = tmp_path / "net" / "wlan0"
    net.mkdir(parents=True)
    monkeypatch.setattr(ch, "SYS_NET", str(tmp_path / "net"))
    monkeypatch.setattr(ch, "backend", lambda: "wpa")
    monkeypatch.setattr(ch, "_wpa_up", lambda *a: False)
    assert ch.wifi_up("ezshare", guard_dev="eno1", iface="wlan0") is False


def test_wifi_up_refuses_an_interface_this_box_does_not_have(tmp_path, monkeypatch):
    """The other arm, now that the one above cannot drift into it: a `wifi_iface` naming a device that
    is not present must fail with the message that names the setting, not attempt to associate."""
    monkeypatch.setattr(ch, "SYS_NET", str(tmp_path / "net"))  # empty — no interfaces at all
    monkeypatch.setattr(ch, "backend", lambda: "wpa")
    monkeypatch.setattr(ch, "_wpa_up", lambda *a: pytest.fail("must not associate on a missing iface"))
    assert ch.wifi_up("ezshare", guard_dev="eno1", iface="wlan0") is False


def test_wpa_up_prefers_sys_and_never_asks_wpa_cli_when_it_answers(monkeypatch):
    """PRECEDENCE, asserted rather than inherited from the host. `associated()` is the primary because
    wpa_cli needs a client socket under /tmp and the unit runs ProtectSystem=strict — the read-only-/tmp
    failure that made the harvest report "did not associate within 45s" for a radio that associated in
    four seconds. If a definite /sys verdict still cost a wpa_cli poll, that failure would come straight
    back, so a definite verdict must SHORT-CIRCUIT it."""
    calls = _sh_spy(monkeypatch, {"wpa_cli": (0, "wpa_state=COMPLETED\n")})
    _assoc(monkeypatch, True)
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    assert ch._wpa_up("wlp1s0", "s", "p", "192.168.4.2/24", 10) is True
    assert not any(c.startswith("wpa_cli") and "status" in c for c, _ in calls), (
        "a definite /sys verdict must not cost a wpa_cli status poll"
    )


def test_a_definite_not_associated_is_never_overridden_by_wpa_cli(monkeypatch):
    """THE INVARIANT THE BOX EXPOSED. /sys says carrier=0 (up, not associated) while a stubbed wpa_cli
    says COMPLETED. The fallback exists for "this driver will not tell me" (None), NOT to argue with a
    definite answer — consulting it here would reinstate exactly the guess `cb63b31` removed.

    This is also the real 2026-07-29 shape: on the vigil box wlp1s0 exists and is down, so `associated`
    returned False and `_wpa_up` correctly returned False — while two tests that never pinned it
    asserted True and failed. The production code was right; the tests were reading the host."""
    _sh_spy(monkeypatch, {"wpa_cli": (0, "wpa_state=COMPLETED\n")})
    _assoc(monkeypatch, False)
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    t = iter([0.0, 0.0, 99.0, 99.0, 99.0, 99.0])
    monkeypatch.setattr(ch.time, "monotonic", lambda: next(t, 99.0))
    monkeypatch.setattr(ch, "_wpa_down", lambda i, root=None: True)
    assert ch._wpa_up("wlp1s0", "s", "p", "192.168.4.2/24", 5) is False


def test_wpa_up_falls_back_to_wpa_cli_only_when_sys_cannot_tell(monkeypatch):
    """The other arm: a driver that exposes no carrier at all yields None, and THEN wpa_cli decides.
    Without this the fallback would be covered only by accident — by CI happening to lack the
    interface — which is how it came to be covered at all before today."""
    calls = _sh_spy(monkeypatch, {"wpa_cli": (0, "wpa_state=COMPLETED\n")})
    _assoc(monkeypatch, None)
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    assert ch._wpa_up("wlp1s0", "s", "p", "192.168.4.2/24", 10) is True
    assert any(c.startswith("wpa_cli") and "status" in c for c, _ in calls), (
        "with no /sys verdict the fallback is the only thing that can answer"
    )


def test_every_wpa_cli_call_relocates_its_client_socket_too(monkeypatch):
    """`-p` is only HALF of reaching the right supplicant. wpa_cli also creates its OWN client socket,
    under a compiled-in /tmp that is READ-ONLY for this unit (ProtectSystem=strict; /tmp is not in
    ReadWritePaths). So every call failed —

        Failed to connect to non-global ctrl_ifname: wlp1s0  error: Read-only file system

    — with the server sockets sitting right there. `associated()` routes the STATUS read around this by
    reading /sys, but teardown has no /sys equivalent: `terminate` stayed broken and leaked a root
    supplicant per harvest (measured on the box 2026-07-29). `-s` puts the client socket in the same
    probed-writable directory as `-p`, so both ends are somewhere this unit can actually write."""
    calls = _sh_spy(monkeypatch, {"wpa_cli": (0, "wpa_state=COMPLETED\n")})
    _assoc(monkeypatch, None)  # drive the fallback so a status call happens
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    ch._wpa_up("wlp1s0", "s", "p", "192.168.4.2/24", 10)
    ch._wpa_down("wlp1s0")
    cli = [c for c, _ in calls if c.startswith("wpa_cli")]
    assert cli, "expected wpa_cli calls"
    wdir = ch._wpa_dir()
    for c in cli:
        assert f"-p {wdir}" in c, f"server sockets unpinned — would hit the system daemon: {c}"
        assert f"-s {wdir}" in c, f"client socket left in the read-only /tmp: {c}"


def test_wpa_down_reports_a_terminate_that_failed(monkeypatch, caplog):
    """It used to `return True` unconditionally, so a terminate that never worked reported a clean
    teardown and the harvest reported `ok: true` over a LEAKED root process — `wpa_supplicant -B -i
    wlp1s0` still running, holding an already-deleted conf. Downloads were unaffected (the next run's
    `-B` fails and /sys still sees the association), which is exactly why nobody noticed. A green verdict
    over a failed step is the shape this codebase keeps finding bugs behind, so say it."""
    import logging

    _sh_spy(monkeypatch, {"wpa_cli": (255, "Failed to connect to non-global ctrl_ifname: wlp1s0")})
    # Drive the INCIDENT this test documents: a supplicant that really did survive. The warning is no
    # longer unconditional (FOLLOWUPS-II §2 — it fired twice per cycle on a box with nothing to leak,
    # and a warning that cries wolf is one nobody reads), so the leak has to be present for the leak
    # message to be asserted. The other arm is `..._does_not_cry_wolf` below.
    monkeypatch.setattr(ch, "_live_supplicants", lambda iface: [4242])
    with caplog.at_level(logging.WARNING):
        assert ch._wpa_down("wlp1s0") is False
    msg = " ".join(r.getMessage() for r in caplog.records)
    assert "terminate failed" in msg and "wlp1s0" in msg
    assert "STILL RUNNING" in msg and "4242" in msg, (
        "the operator needs to know a supplicant survived, and which pid it is"
    )


def test_wpa_down_does_not_cry_wolf_when_no_supplicant_survived(monkeypatch, caplog):
    """The other arm, and the reason the warning above is now conditional. On the live box a terminate
    with no control socket returns rc=255 — the NORMAL state once our supplicant has exited — and the
    old unconditional warning claimed a leak twice per cycle, forever. The failure is still REPORTED
    (rc reaches the caller); it is simply no longer described as something it is not."""
    import logging

    _sh_spy(monkeypatch, {"wpa_cli": (255, "Failed to connect to non-global ctrl_ifname: wlp1s0")})
    monkeypatch.setattr(ch, "_live_supplicants", lambda iface: [])
    with caplog.at_level(logging.INFO):
        assert ch._wpa_down("wlp1s0") is False, "a failed teardown must still report failure"
    msg = " ".join(r.getMessage() for r in caplog.records)
    assert "nothing to terminate" in msg, msg
    assert not [r for r in caplog.records if r.levelname == "WARNING"], (
        "nothing was bound to the interface — a leak warning here would be false"
    )


def test_wpa_down_still_flushes_and_downs_even_when_terminate_fails(monkeypatch):
    """Reporting the failure must not turn into skipping the rest. The address flush is what stops
    anything routing over a half-torn link, so it and the link-down run regardless."""
    calls = _sh_spy(monkeypatch, {"wpa_cli": (255, "nope")})
    assert ch._wpa_down("wlp1s0") is False
    flat = [c for c, _ in calls]
    assert flat[0].startswith("ip addr flush"), "the flush must still come first"
    assert any("link set wlp1s0 down" in c for c in flat), "and the link must still go down"


# ── harvest's own parameters must reach the client it builds ────────────────────────────────────────
def test_harvest_threads_its_bounds_and_ignore_list_into_the_client(tmp_path, monkeypatch):
    """`EzShare(base, timeout=timeout, retries=retries, ignore=ignore)`. Every one of those is a
    parameter `harvest` accepts and forwards, and nothing observed the forwarding — so each could be
    dropped or None'd while every assertion about the MIRRORED FILES still passed.

    They are not cosmetic. `timeout` and `retries` bound a client talking to a Wi-Fi SD card over an
    ad-hoc AP; dropping them silently substitutes the class defaults (20 s / 5), which is right today
    and wrong the moment an operator tunes them for a slow card. `ignore` is what keeps the mirror from
    dragging the card's own junk into the archive."""
    _card(monkeypatch)
    seen = {}
    real = ch.EzShare

    def spy(base, **kw):
        seen["base"], seen["kw"] = base, dict(kw)
        return real(base, **kw)

    monkeypatch.setattr(ch, "EzShare", spy)
    ch.harvest(str(tmp_path), base="http://card.local", nights={"20260725"}, timeout=7.5, retries=2, ignore=("*.TMP",))

    assert seen["base"] == "http://card.local", "the configured base must reach the client"
    assert seen["kw"]["timeout"] == 7.5, "a tuned timeout must not silently become the class default"
    assert seen["kw"]["retries"] == 2
    assert seen["kw"]["ignore"] == ("*.TMP",), "the ignore list is what keeps card junk out of the archive"


def test_harvest_starts_its_tally_at_zero_and_accumulates_real_bytes(tmp_path, monkeypatch):
    """The stats dict is the caller's only report — webmon renders it and the poller decides on it. A
    key initialised wrong or an accumulator that never adds reads as "nothing happened" for a run that
    did work, which is indistinguishable from a card that was not there."""
    _card(monkeypatch)
    st = ch.harvest(str(tmp_path), nights={"20260725"})

    for k in ("files", "bytes", "skipped", "nights", "nights_on_card", "reaped"):
        assert isinstance(st[k], int), f"{k} must be an int counter"
    assert st["short"] == [] and st["errors"] == [], "list keys start empty, not None"
    assert st["partial"] is False, "a completed run is not partial"

    on_disk = sum(p.stat().st_size for p in tmp_path.rglob("*") if p.is_file())
    assert st["bytes"] == on_disk > 0, (
        "the byte tally must be the bytes actually written — an accumulator that never adds reads as a no-op run"
    )


def test_a_passed_deadline_stops_cleanly_and_says_it_was_partial(tmp_path, monkeypatch):
    """`deadline` is a monotonic cap, and the docstring is explicit: a truncated run is fine because
    skip-if-present resumes tomorrow, but a run that never returns is not. The caller can only act on
    that if `partial` says so — a truncated run reporting `partial: False` is a silently short mirror."""
    _card(monkeypatch)
    st = ch.harvest(str(tmp_path), nights={"20260725"}, deadline=time.monotonic() - 1)
    assert st["partial"] is True, "a run stopped by its deadline must report itself partial"
    assert st["files"] == 0, "and must not claim work it did not do"


# ── EzShare._get: the retry ladder and the declared length ──────────────────────────────────────────
def _urlopen_script(monkeypatch, script, headers=None):
    """Drives _get with a scripted sequence: each entry is bytes (a body) or an exception to raise.
    Records the timeout it was called with, because that bound is the whole reason the harvest cannot
    hang on a card that stops answering mid-transfer."""
    seen = {"timeouts": [], "sleeps": []}
    it = iter(script)

    class R:
        def __init__(self, body):
            self._b, self.headers = body, (headers or {})

        def read(self):
            return self._b

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def fake_urlopen(u, timeout=None, **kw):
        seen["timeouts"].append(timeout)
        nxt = next(it)
        if isinstance(nxt, BaseException):
            raise nxt
        return R(nxt)

    monkeypatch.setattr(ch.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(ch.time, "sleep", lambda s: seen["sleeps"].append(s))
    return seen


def test_get_retries_with_a_widening_backoff_rather_than_hammering(monkeypatch):
    """`time.sleep(0.4 * (attempt + 1))`. The card is a Wi-Fi SD adapter that drops requests under
    load, so the retry is the difference between a night collected and a night missed — but a FLAT
    retry just re-hits a card that is already struggling. The widening is the point, and no test
    observed either the delays or how many attempts were made."""
    seen = _urlopen_script(monkeypatch, [OSError("reset"), OSError("reset"), b"ok"])
    ez = ch.EzShare("http://card", timeout=9.0, retries=5)
    assert ez._get("http://card/x") == b"ok"
    assert seen["sleeps"] == [0.4, 0.8], "each retry waits longer than the last"
    assert seen["timeouts"] == [9.0, 9.0, 9.0], "the configured timeout bounds EVERY attempt, not just the first"


def test_get_gives_up_after_the_configured_number_of_attempts(monkeypatch):
    """`retries` is an operator dial. Exhausting it raises a RuntimeError that WRAPS the last transport
    error and names the URL — both halves matter: the URL says which file of ~1200 failed, and the
    wrapped error says whether the card refused, timed out, or vanished. Dropping either leaves the
    operator with "harvest failed" and nothing to act on."""
    seen = _urlopen_script(monkeypatch, [OSError("boom-1"), OSError("boom-2")])
    ez = ch.EzShare("http://card", retries=2)
    with pytest.raises(RuntimeError) as e:
        ez._get("http://card/x")
    assert "http://card/x" in str(e.value), "the failing URL must be named"
    assert "boom-2" in str(e.value), "and the LAST error, not the first — that is the one that stuck"
    assert len(seen["timeouts"]) == 2, "exactly `retries` attempts, no more and no fewer"
    assert seen["sleeps"] == [0.4, 0.8], "a backoff after every failed attempt, including the last"


def test_get_returns_the_servers_declared_length_not_the_listings_guess(monkeypatch):
    """Content-Length is EXACT; the listing prints a ceil-rounded KB string. `short_read` trusts the
    declared value first precisely because comparing received bytes against display text made half of
    every download look truncated."""
    _urlopen_script(monkeypatch, [b"12345"], headers={"Content-Length": "5"})
    ez = ch.EzShare("http://card")
    assert ez._get("http://card/x", want_length=True) == (b"12345", 5)


def test_a_server_that_declares_nothing_usable_reports_zero_not_a_crash(monkeypatch):
    """`int(...)` on a missing or garbage header. Zero means "no declaration", which `short_read` reads
    as "fall back to the listing" — a raise here would take down a harvest over a header."""
    _urlopen_script(monkeypatch, [b"body"], headers={})
    assert ch.EzShare("http://card")._get("http://card/x", want_length=True) == (b"body", 0)

    _urlopen_script(monkeypatch, [b"body"], headers={"Content-Length": "not-a-number"})
    assert ch.EzShare("http://card")._get("http://card/x", want_length=True) == (b"body", 0)


@pytest.mark.parametrize("out,detail", [("", "no output"), ("first line\nlast line\n", "last line")])
@pytest.mark.parametrize("leaked", [[], [4242, 7]])
def test_wpa_down_names_the_interface_the_code_and_the_last_output_line(monkeypatch, caplog, out, detail, leaked):
    """Both teardown verdicts carry the interface, the return code and the last line of output. The
    leak check asks about the interface it tears down. Mutate-diff on #4535 found these unobserved."""
    import logging

    _sh_spy(monkeypatch, {"wpa_cli": (255, out)})
    asked = []
    monkeypatch.setattr(ch, "_live_supplicants", lambda iface: asked.append(iface) or leaked)
    with caplog.at_level(logging.INFO):
        assert ch._wpa_down("wlp1s0") is False
    assert asked == ["wlp1s0"]
    if leaked:
        want = (
            f"cpap: wpa_cli terminate failed on wlp1s0 (rc=255, {detail}) — supplicant STILL RUNNING as pid(s) 4242, 7"
        )
    else:
        want = (
            f"cpap: wpa_cli terminate returned rc=255 on wlp1s0 ({detail}) — no supplicant is bound to it, "
            "so there was nothing to terminate"
        )
    msgs = [r.getMessage() for r in caplog.records if "terminate" in r.getMessage()]
    assert msgs == [want], msgs


# ── Tern batch 42, H2: what answered, and what counts ───────────────────────────────────────────────
PORTAL = b"<html><body>Sign in to continue</body></html>"
EMPTY_DIR = "   Total Entries: 0 Total Size: 0KB\n"


def _site(monkeypatch, root=ROOT, settings=SETTINGS, datalog=DATALOG, night25=NIGHT, night24=NIGHT):
    def enc(v):
        return v if isinstance(v, bytes) else v.encode()

    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    monkeypatch.setattr(
        ch.urllib.request,
        "urlopen",
        _urlopen(
            {
                "dir?dir=A:%5CSETTINGS": enc(settings),
                "dir?dir=A:%5CDATALOG": enc(datalog),
                "20260725": enc(night25),
                "20260724": enc(night24),
                "dir?dir=A:": enc(root),
                "download?file=STR.EDF": b"S" * (105 * 1024),
                "download?file=CS.JSON": b"C" * 1024,
                "download?file=BRP.EDF": b"B" * (2229 * 1024),
            }
        ),
    )


def test_a_listing_page_has_a_row_or_the_footer():
    assert ch.is_listing_page(ROOT) is True
    assert ch.is_listing_page(EMPTY_DIR) is True
    assert ch.is_listing_page(PORTAL.decode()) is False
    assert ch.is_listing_page("") is False


def test_a_portal_page_at_the_root_is_an_error_not_an_empty_card(tmp_path, monkeypatch):
    """F2: a 200 page that is no listing gave the empty-card blob, and the manual pull said `ok`."""
    _site(monkeypatch, root=PORTAL)
    st = ch.harvest(str(tmp_path))
    assert st["answered"] == "not-a-listing"
    assert st["errors"] == ["card root: the card answered with a page that is not a directory listing"]
    assert st["nights_on_card"] is None and st["files"] == 0
    assert ch.outcome(st) == "error"


def test_an_empty_card_root_is_a_listing_and_barren(tmp_path, monkeypatch):
    _site(monkeypatch, root=EMPTY_DIR)
    st = ch.harvest(str(tmp_path))
    assert st["answered"] == "listing" and st["errors"] == []
    assert st["nights_on_card"] is None
    assert ch.outcome(st) == "barren"


def test_a_card_with_no_DATALOG_has_no_night_count(tmp_path, monkeypatch):
    """F3: no DATALOG and an empty DATALOG both read `nights_on_card: 0`."""
    _site(monkeypatch, root=ROOT.splitlines(keepends=True)[0] + ROOT.splitlines(keepends=True)[1])
    st = ch.harvest(str(tmp_path))
    assert st["nights_on_card"] is None and st["files"] == 2
    assert ch.outcome(st) == "ok"


def test_an_empty_DATALOG_counts_zero_nights(tmp_path, monkeypatch):
    _site(monkeypatch, datalog=EMPTY_DIR)
    st = ch.harvest(str(tmp_path))
    assert st["nights_on_card"] == 0 and st["nights"] == 0


def test_a_DATALOG_that_is_no_listing_is_an_error_with_no_night_count(tmp_path, monkeypatch):
    _site(monkeypatch, datalog=PORTAL)
    st = ch.harvest(str(tmp_path))
    assert st["nights_on_card"] is None and st["nights"] == 0
    assert st["errors"] == ["DATALOG: the card answered with a page that is not a directory listing"]


def test_a_SETTINGS_page_that_is_no_listing_is_an_error_and_the_walk_goes_on(tmp_path, monkeypatch):
    _site(monkeypatch, settings=PORTAL)
    st = ch.harvest(str(tmp_path))
    assert st["errors"] == ["SETTINGS: the card answered with a page that is not a directory listing"]
    assert st["nights"] == 2 and st["nights_on_card"] == 2


def test_a_night_that_is_no_listing_is_an_error_and_not_counted(tmp_path, monkeypatch):
    _site(monkeypatch, night24=PORTAL)
    st = ch.harvest(str(tmp_path))
    assert st["night_keys"] == ["20260725"]
    assert st["errors"] == ["20260724: the card answered with a page that is not a directory listing"]


def test_an_empty_night_directory_is_not_a_harvested_night(tmp_path, monkeypatch):
    """F4: the walk counted every night it entered, an empty one too."""
    _site(monkeypatch, night24=EMPTY_DIR)
    st = ch.harvest(str(tmp_path))
    assert st["nights"] == 1 and st["night_keys"] == ["20260725"]
    assert st["nights_on_card"] == 2


def test_a_night_whose_files_are_all_present_still_counts(tmp_path, monkeypatch):
    _site(monkeypatch)
    ch.harvest(str(tmp_path))
    st = ch.harvest(str(tmp_path))
    assert st["files"] == 0 and st["skipped"] > 0
    assert st["night_keys"] == ["20260724", "20260725"]


def test_an_empty_night_set_pulls_no_night(tmp_path, monkeypatch):
    """F5: `nights=set()` read as falsy, so it pulled every night. Only None means every night."""
    _site(monkeypatch)
    st = ch.harvest(str(tmp_path), nights=set())
    assert st["nights"] == 0 and st["nights_on_card"] == 2
    assert not (tmp_path / "DATALOG").exists()


def test_listing_page_is_None_for_a_page_that_is_no_listing(monkeypatch):
    _site(monkeypatch, root=PORTAL)
    ez = ch.EzShare()
    assert ez.listing_page() is None
    _site(monkeypatch, root=EMPTY_DIR)
    assert ch.EzShare().listing_page() == []


def _blob(**kw):
    b = {"files": 1, "skipped": 0, "short": [], "errors": [], "partial": False}
    b.update(kw)
    return b


def test_outcome_reads_error_then_partial_then_barren():
    assert ch.outcome(_blob()) == "ok"
    assert ch.outcome(_blob(files=0, skipped=3)) == "ok"
    assert ch.outcome(_blob(files=0)) == "barren"
    assert ch.outcome(_blob(files=0, partial=True)) == "partial"
    assert ch.outcome(_blob(files=0, partial=True, short=["x"])) == "error"
    assert ch.outcome(_blob(errors=["x"])) == "error"


# ── Tern batch 42, H2: the walk's own lines, each observed (mutation diff #6625) ─────────────────────
def _row(name, href, size="1KB"):
    return f'   2026- 7-26    6:42:26   {size:>12}  <a href="{href}"> {name}</a>\n'


def _dir(name, href):
    return f'   2026- 7-26   17: 0: 0         &lt;DIR&gt;   <a href="{href}"> {name}</a>\n'


def _serve(monkeypatch, mapping, calls=None):
    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    monkeypatch.setattr(ch.urllib.request, "urlopen", _urlopen(mapping, calls))


def test_harvest_gives_the_client_its_default_timeout_and_retries(tmp_path, monkeypatch):
    seen = {}

    class _Client:
        def __init__(self, base, timeout, retries, ignore):
            seen.update(timeout=timeout, retries=retries)

        def listing_page(self, href):
            return None

    monkeypatch.setattr(ch, "EzShare", _Client)
    ch.harvest(str(tmp_path))
    assert seen == {"timeout": 20.0, "retries": 5}


def test_one_entry_never_ends_the_walk_of_its_directory(tmp_path, monkeypatch):
    """A directory row, a short read, a transport error and a present file each pass to the next row."""
    root = (
        _dir("SETTINGS", "dir?dir=A:%5CSETTINGS")
        + _row("S.edf", "download?file=S.EDF", "4KB")
        + _row("A.edf", "download?file=A.EDF")
        + _row("B.edf", "download?file=B.EDF")
        + _row("C.edf", "download?file=C.EDF")
    )
    _serve(
        monkeypatch,
        {
            "dir?dir=A:%5CSETTINGS": EMPTY_DIR.encode(),
            "download?file=S.EDF": (b"S" * 1024, 4096),
            "download?file=A.EDF": OSError("down"),
            "download?file=B.EDF": b"B" * 1024,
            "download?file=C.EDF": b"C" * 1024,
            "dir?dir=A:": root.encode(),
        },
    )
    (tmp_path / ch.local_name("B.edf")).write_bytes(b"B" * 1024)
    st = ch.harvest(str(tmp_path))
    assert (st["files"], st["skipped"], len(st["short"]), len(st["errors"])) == (1, 1, 1, 1)
    assert (tmp_path / ch.local_name("C.edf")).read_bytes() == b"C" * 1024


def test_a_DATALOG_that_is_no_listing_does_not_end_the_root_walk(tmp_path, monkeypatch):
    root = _dir("DATALOG", "dir?dir=A:%5CDATALOG") + _dir("datalog", "dir?dir=A:%5Cdl2")
    _serve(
        monkeypatch,
        {
            "dir?dir=A:%5CDATALOG": PORTAL,
            "dir?dir=A:%5Cdl2": DATALOG.encode(),
            "20260725": NIGHT.encode(),
            "20260724": NIGHT.encode(),
            "download?file=BRP.EDF": b"B" * (2229 * 1024),
            "dir?dir=A:": root.encode(),
        },
    )
    st = ch.harvest(str(tmp_path))
    assert st["nights_on_card"] == 2 and st["night_keys"] == ["20260724", "20260725"]


def test_an_empty_night_after_a_skipped_file_is_not_counted(tmp_path, monkeypatch):
    """F4 baseline is files PLUS skipped: a skipped file before an empty night must not count it."""
    _site(monkeypatch)
    ch.harvest(str(tmp_path))
    _site(monkeypatch, night25=EMPTY_DIR)
    st = ch.harvest(str(tmp_path))
    assert st["skipped"] > 0 and st["night_keys"] == ["20260724"] and st["nights"] == 1


def test_a_walk_reaps_a_stale_part_and_counts_it(tmp_path, monkeypatch):
    _site(monkeypatch)
    st = ch.harvest(str(tmp_path))
    assert st["reaped"] == 0
    real = next(p for p in tmp_path.iterdir() if p.name.upper() == "STR.EDF")
    part = real.with_name(real.name + ".part")
    part.write_bytes(real.read_bytes())
    st = ch.harvest(str(tmp_path))
    assert st["reaped"] == 1 and not part.exists()


def test_a_deadline_equal_to_now_is_not_yet_passed(tmp_path, monkeypatch):
    _site(monkeypatch)
    monkeypatch.setattr(ch.time, "monotonic", lambda: 100.0)
    st = ch.harvest(str(tmp_path), deadline=100.0)
    assert st["partial"] is False and st["nights"] == 2


def test_listing_page_joins_the_href_to_the_base(monkeypatch):
    calls = []
    _serve(monkeypatch, {"dir?dir=A:": EMPTY_DIR.encode()}, calls)
    assert ch.EzShare("http://card.test/").listing_page("dir?dir=A:%5CDATALOG") == []
    assert calls == ["http://card.test/dir?dir=A:%5CDATALOG"]


def test_listing_page_reads_a_page_with_bytes_that_are_not_utf8(monkeypatch):
    _serve(monkeypatch, {"dir?dir=A:": b"\xff\xfe" + EMPTY_DIR.encode()})
    assert ch.EzShare().listing_page() == []


def test_listing_page_applies_the_client_ignore_list(monkeypatch):
    _serve(monkeypatch, {"dir?dir=A:": ROOT.encode()})
    rows = ch.EzShare(ignore=("STR.EDF",)).listing_page()
    assert [r["name"] for r in rows] == ["SETTINGS", "DATALOG"]


# ── the destination guard ───────────────────────────────────────────────────────────────────────────
def test_escapes_root_reads_the_root_itself_as_inside(tmp_path):
    """`dest == root` is the degenerate case, and a plain prefix test gets it wrong in both
    directions depending on the trailing slash. It is inside."""
    assert ch.escapes_root(str(tmp_path), str(tmp_path)) is False


def test_escapes_root_reads_a_subdir_as_inside(tmp_path):
    assert ch.escapes_root(str(tmp_path), str(tmp_path / "captures" / "cpap")) is False


def test_escapes_root_reads_an_absolute_dest_subdir_as_outside(tmp_path):
    """`os.path.join(root, "/mnt/x")` DISCARDS the root, so an absolute `dest_subdir` silently aims
    the walk off the box tree. That is the case the config key cannot be trusted to declare."""
    assert ch.escapes_root(str(tmp_path), "/mnt/nas-export/cpap") is True


def test_escapes_root_does_not_read_a_name_prefix_as_inside(tmp_path):
    """`/srv/tepna-old` starts with `/srv/tepna` and is a different tree. The separator is the test."""
    sibling = tmp_path.parent / (tmp_path.name + "-old")
    sibling.mkdir()
    assert ch.escapes_root(str(tmp_path), str(sibling)) is True


def test_escapes_root_resolves_a_symlink_that_leaves_the_root(tmp_path):
    """A `captures` symlink onto a share reads as an escape, because that is what it is. Resolution
    first, comparison second — the other order calls every symlinked destination local."""
    elsewhere = tmp_path.parent / (tmp_path.name + "-elsewhere")
    elsewhere.mkdir()
    (tmp_path / "captures").symlink_to(elsewhere)
    assert ch.escapes_root(str(tmp_path), str(tmp_path / "captures" / "cpap")) is True


def test_dest_refusal_permits_the_walk_when_no_mount_is_required(tmp_path):
    """The box root itself is an ordinary directory on most installs, so the guard is opt-in."""
    assert ch.dest_refusal(str(tmp_path / "absent"), False) is None


def test_dest_refusal_permits_the_walk_on_a_real_mountpoint():
    """`/` is a mountpoint on every host that runs this suite, so this arm needs no double."""
    assert ch.dest_refusal("/", True) is None


def test_dest_refusal_names_a_present_directory_with_nothing_mounted(tmp_path):
    """THE DEFECT: an unmounted mountpoint is a present, empty, writable directory on the boot disk.
    `os.path.isdir` calls it ready; only `os.path.ismount` separates the two."""
    msg = ch.dest_refusal(str(tmp_path), True)
    assert msg is not None
    assert str(tmp_path) in msg and "boot disk" in msg


def test_dest_refusal_names_an_absent_directory_differently(tmp_path):
    """Absent and present-but-unmounted need different sentences: the operator fixes them
    differently, and a borrowed reason sends them to the wrong place."""
    msg = ch.dest_refusal(str(tmp_path / "absent"), True)
    assert msg is not None
    assert "is absent" in msg and "boot disk" not in msg


def test_harvest_refuses_an_unmounted_destination_before_it_writes(tmp_path, monkeypatch):
    """`fetch` creates its tree with `makedirs(..., exist_ok=True)`, so the walk cannot be allowed to
    start. The card is never consulted, nothing is written, and `answered` stays None because no page
    was read (row `2026-12-02-cpap-harvest-creates-an-unmounted-destination`)."""

    def consulted(*_a, **_k):
        raise AssertionError("the card was consulted over an unmounted destination")

    monkeypatch.setattr(ch.urllib.request, "urlopen", consulted)
    dest = tmp_path / "captures" / "cpap"
    st = ch.harvest(str(dest), require_mount=True)
    assert st["refused"] is not None and str(dest) in st["refused"]
    assert st["errors"] == ["dest: " + st["refused"]]
    assert st["answered"] is None
    assert st["files"] == 0 and st["nights"] == 0
    assert not dest.exists(), "a refusal that still created the tree is the defect"
    assert ch.outcome(st) == "error", "both readings of the blob must call a refusal a failure"


def test_should_fetch_refetches_a_0_byte_file_on_a_size_less_listing(tmp_path):
    """The one judgement a size-less listing supports: a 0-byte file holds no capture. Before this
    arm such a file was kept forever, because every later run read it as present and unjudgeable."""
    p = tmp_path / "x.edf"
    p.write_bytes(b"")
    assert ch.should_fetch({"name": "x.edf", "size": ""}, str(p)) is True


def test_short_read_reads_0_bytes_as_short_with_nothing_declared():
    """No Content-Length and no listed size leaves one fact: an empty body is not a file."""
    assert ch.short_read({"name": "x.edf", "size": ""}, 0) is True
    assert ch.short_read({"name": "x.edf", "size": ""}, 1024) is False


# ── the size window's own edges ─────────────────────────────────────────────────────────────────────
# Each test below was written against a named mutation survivor from the diff-scoped gate on #6735.
def test_should_fetch_refetches_a_4_kb_file_a_1_kb_row_described(tmp_path):
    """4 KB on disk is not the file a `1KB` row described, and the window is tight on the high
    side, so the next run fetches it again. The `want <= 0` guard asks whether a size was LISTED,
    never how big the file is: widened to `want <= 1` it sends every 1 KB row down the 0-byte arm,
    where any non-empty file reads as present and the wrong bytes stay forever."""
    p = tmp_path / "x.edf"
    p.write_bytes(b"x" * 4096)
    assert ch.should_fetch({"name": "x.edf", "size": "1KB"}, str(p)) is True


def test_short_read_refuses_a_4_kb_body_a_1_kb_row_described():
    """The same guard on the body: 4 KB is not the file the row described, so it is not complete.
    The smallest size a card can print must still reach the window comparison."""
    assert ch.short_read({"name": "x.edf", "size": "1KB"}, 4096) is True
    assert ch.short_read({"name": "x.edf", "size": "1KB"}, 1024) is False


# THE TOP EDGE IS `(low, high]`, and `size_window_kb` adds a `+1e-6` KB epsilon to its high edge.
# That epsilon is below one float step once the printed size passes about 1.7e10 KB, so it vanishes
# there and `high` becomes the printed size exactly. Only at that scale do `<= high` and `< high`
# disagree, which is why the row below prints a size no card will ever serve. `32768GB` is 2**35 KB,
# a power of two, so the window edge and the byte count are both exact.
_TOP_ROW = {"name": "x.edf", "size": "32768GB"}
_TOP_KB = 2.0**35
_TOP_BYTES = 2**45


def test_the_window_top_is_a_reachable_value_at_this_scale():
    """The premise the two tests below stand on, stated rather than assumed."""
    lo, hi = ch.size_window_kb(str(_TOP_ROW["size"]))
    assert hi == _TOP_KB, "the epsilon must vanish here, or the top edge cannot be reached at all"
    assert lo < _TOP_KB
    assert _TOP_BYTES / 1024.0 == _TOP_KB


def test_short_read_accepts_a_body_exactly_at_the_window_top():
    """A body at the top edge is complete, because the window includes it. `< high` there calls a
    whole file short and re-fetches it forever."""
    assert ch.short_read(_TOP_ROW, _TOP_BYTES) is False


def test_should_fetch_keeps_a_file_exactly_at_the_window_top(tmp_path, monkeypatch):
    """The same edge on the skip test, which reads the size off the filesystem. A double supplies
    the size, because no filesystem under this suite holds 32 TB."""
    p = tmp_path / "x.edf"
    p.write_bytes(b"x")
    monkeypatch.setattr(ch.os.path, "getsize", lambda _p: _TOP_BYTES)
    assert ch.should_fetch(_TOP_ROW, str(p)) is False


def test_the_size_helpers_tolerate_an_absent_listing_value():
    """`should_fetch` and `short_read` read `entry.get("size")` with NO default, so an absent key
    arrives as None. Each helper reads its argument as `(s or "")`, and this pins that tolerance.
    The call site passes an untyped `dict.get`, so the double below is typed the same way."""
    absent: object = None
    assert ch.size_kb(absent) == 0.0  # type: ignore[arg-type]
    assert ch.size_tolerance_kb(absent) == 0.0  # type: ignore[arg-type]
    assert ch.size_window_kb(absent) == (0.0, 0.0)  # type: ignore[arg-type]


def test_should_fetch_refetches_a_0_byte_file_on_a_row_with_no_size_key_at_all(tmp_path):
    """A row the listing never gave a size reaches the same arm as a row whose size is empty."""
    p = tmp_path / "x.edf"
    p.write_bytes(b"")
    assert ch.should_fetch({"name": "x.edf"}, str(p)) is True


def test_short_read_reads_0_bytes_as_short_on_a_row_with_no_size_key_at_all():
    """The body half of the same absence."""
    assert ch.short_read({"name": "x.edf"}, 0) is True
    assert ch.short_read({"name": "x.edf"}, 1024) is False


def test_escapes_root_reads_a_box_root_of_slash_as_containing_everything():
    """`/` is the one root whose own realpath ends in the separator, so the prefix is built by
    stripping that separator and adding one back. A strip that reads WHITESPACE instead builds `//`
    and then calls every path on the box an escape."""
    assert ch.escapes_root("/", "/tmp/cpap") is False


def test_escapes_root_strips_only_the_separator_from_the_root(tmp_path):
    """The strip takes the separator and nothing else. A root whose own last character also sits in
    a wider strip set loses it, and then its own subdirectory reads as outside."""
    root = tmp_path / "rootX"
    (root / "cpap").mkdir(parents=True)
    assert ch.escapes_root(str(root), str(root / "cpap")) is False


# ── Rook H1 and H2 (Tern #24912): a listed name or size that the walk must not trust ─────────────────
@pytest.mark.parametrize(
    "name",
    ["", ".", "..", "../../outside.edf", "/tmp/abs.edf", "a/b.edf", "a\\b.edf", "a\x00b", "a\x1fb", "a\x7fb"],
)
def test_a_name_that_is_not_one_path_segment_is_refused_by_name(name):
    assert ch.name_refusal(name) == f"{name!r}: not one path segment, so nothing was written"


@pytest.mark.parametrize("name", ["STR.EDF", "20260725_225050_CSL.edf", "a b.edf", "..a", "a..edf", "~a", "a\x80b"])
def test_a_name_of_one_path_segment_passes(name):
    # The edges of the refused set: a space (0x20) and `~` (0x7e) sit next to it, and 0x80 is past DEL.
    assert ch.name_refusal(name) is None


def test_the_walk_refuses_a_climbing_name_and_still_fetches_the_good_one(tmp_path, monkeypatch):
    calls = []
    page = _row("../../outside.edf", "f/bad") + _row("STR.EDF", "f/str")
    _serve(monkeypatch, {"dir?dir=A:": page.encode(), "f/str": b"S" * 900, "f/bad": b"X" * 900}, calls)
    dest = tmp_path / "box" / "cpap"
    st = ch.harvest(str(dest))
    assert st["errors"] == ["'../../outside.edf': not one path segment, so nothing was written"]
    assert st["files"] == 1 and st["skipped"] == 0 and st["bytes"] == 900
    assert (dest / "STR.edf").read_bytes() == b"S" * 900, "the good file still arrives"
    assert not any(u.endswith("f/bad") for u in calls), "a refused name costs no request"
    assert sorted(p.name for p in tmp_path.rglob("*") if p.is_file()) == ["STR.edf"], "the bad name wrote nothing"
    assert ch.outcome(st) == "error", "a refused file keeps the job owed"


def test_fetch_refuses_a_climbing_name_before_it_makes_a_folder(tmp_path, monkeypatch):
    calls = []
    _serve(monkeypatch, {"f/bad": b"X" * 900}, calls)
    ez = ch.EzShare("http://card")
    target = tmp_path / "new"
    with pytest.raises(ValueError, match=r"^'\.\./x\.edf': not one path segment, so nothing was written$"):
        ez.fetch({"name": "../x.edf", "href": "f/bad", "size": "1KB"}, str(target))
    assert not target.exists() and calls == []


@pytest.mark.parametrize("size", ["1.2.3KB", ".KB", "1..2MB"])
def test_a_size_number_that_does_not_read_is_no_size(size):
    assert ch.size_kb(size) == 0.0


def test_a_size_with_two_dots_no_longer_ends_the_walk(tmp_path, monkeypatch):
    page = _row("A.edf", "f/a", size="1.2.3KB") + _row("B.edf", "f/b")
    _serve(monkeypatch, {"dir?dir=A:": page.encode(), "f/a": b"A" * 900, "f/b": b"B" * 900})
    st = ch.harvest(str(tmp_path))
    assert st["errors"] == [] and st["files"] == 2, "both files arrive, by the declared length"
    assert (tmp_path / "A.edf").read_bytes() == b"A" * 900
