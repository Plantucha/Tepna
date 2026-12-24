# tepna-capture — tests/test_cpap_harvest_walk.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Read 42 unit 1 (board #24170, ruling #24191): what the walk of `cpap_harvest.harvest` does with a
# listing that fails, a row it cannot read, a size that is no number and a name or address that leaves
# its place. Each page here is made up. No card and no network is opened.

import io
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cpap_harvest as ch  # noqa: E402

KB = b"k" * 1024

# The stored page of night 20260725, as `tests/test_cpap_harvest.py` holds it: 5 files, `.` and `..`.
STORED_NIGHT = """
   2026- 7-25   17: 0: 0         &lt;DIR&gt;   <a href="dir?dir=A:%5CDATALOG%5C20260725"> .</a>
   2026- 7-25   17: 0: 0         &lt;DIR&gt;   <a href="dir?dir=A:%5CDATALOG"> ..</a>
   2026- 7-26    3:50:50           1KB  <a href="http://192.0.2.1/download?file=D%5C202607~1.EDF"> 20260725_225050_CSL.edf</a>
   2026- 7-26    6:42:26           2KB  <a href="http://192.0.2.1/download?file=D%5C202607~2.EDF"> 20260725_225050_EVE.edf</a>
   2026- 7-26   10:10:56         204KB  <a href="http://192.0.2.1/download?file=D%5C202607~3.EDF"> 20260725_225058_PLD.edf</a>
   2026- 7-26   10:10:58          91KB  <a href="http://192.0.2.1/download?file=D%5C202607~4.EDF"> 20260725_225058_SA2.edf</a>
   2026- 7-26   10:10:58        2229KB  <a href="http://192.0.2.1/download?file=D%5C202607~5.EDF"> 20260725_225058_BRP.edf</a>
   Total Entries: 7 Total Size: 2527KB
"""


def _row(name, href=None, size="1KB"):
    href = href or f"download?file={name}"
    return f'   2026- 7-26    6:42:26   {size:>12}  <a href="{href}"> {name}</a>\n'


def _dir(name, href):
    return f'   2026- 7-26   17: 0: 0         &lt;DIR&gt;   <a href="{href}"> {name}</a>\n'


def _foot(n):
    return f"   Total Entries: {n} Total Size: 1KB\n"


class _Resp(io.BytesIO):
    def __init__(self, data):
        super().__init__(data)
        self.headers = {"Content-Length": str(len(data))}

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _serve(monkeypatch, pages, calls=None):
    """`pages` maps the END of an address to a body, a page or an error. The longest end wins."""

    def open_(url, timeout=None):
        if calls is not None:
            calls.append(url)
        for end in sorted(pages, key=len, reverse=True):
            if url.endswith(end):
                val = pages[end]
                if isinstance(val, Exception):
                    raise val
                return _Resp(val if isinstance(val, bytes) else val.encode())
        raise AssertionError(f"unexpected address {url}")

    monkeypatch.setattr(ch.time, "sleep", lambda *_: None)
    monkeypatch.setattr(ch.urllib.request, "urlopen", open_)


ROOT = _row("STR.EDF") + _dir("SETTINGS", "dir?dir=A:%5CSETTINGS") + _dir("DATALOG", "dir?dir=A:%5CDATALOG")
SETTINGS = _row("CS.json")
DATALOG = _dir("20260724", "dir?dir=A:%5CDATALOG%5C20260724") + _dir("20260725", "dir?dir=A:%5CDATALOG%5C20260725")


def _card(**over):
    pages = {
        "dir?dir=A:": ROOT,
        "%5CSETTINGS": SETTINGS,
        "%5CDATALOG": DATALOG,
        "%5C20260724": _row("A_BRP.edf"),
        "%5C20260725": _row("B_BRP.edf"),
        "file=STR.EDF": KB,
        "file=CS.json": KB,
        "file=A_BRP.edf": KB,
        "file=B_BRP.edf": KB,
    }
    pages.update(over)
    return pages


def _files(root):
    return sorted(os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(root) for f in fs)


# ── the footer count ────────────────────────────────────────────────────────────────────────────────
def test_the_footer_of_the_stored_page_counts_each_row_and_the_two_dot_rows():
    assert len(ch.parse_listing(STORED_NIGHT)) == 5
    assert ch.unread_rows(STORED_NIGHT) == 0


def test_a_page_with_no_footer_states_no_count():
    assert ch.unread_rows(_row("A.edf")) is None
    assert ch.unread_rows("") is None
    assert ch.unread_rows(None) is None


def test_a_row_with_no_size_and_a_row_with_a_comma_are_counted_as_not_read():
    no_size = '   2026- 7-26    6:42:26    <a href="download?file=STR.EDF"> STR.EDF</a>\n'
    page = _row("A.edf") + no_size + _row("BIG.edf", size="1,024KB") + _foot(3)
    assert [r["name"] for r in ch.parse_listing(page)] == ["A.edf"]
    assert ch.unread_rows(page) == 2


def test_a_footer_below_the_row_count_convicts_nothing():
    assert ch.unread_rows(_row("A.edf") + _row("B.edf") + _foot(1)) == 0


def test_the_client_gives_the_rows_with_the_count_of_rows_not_read(monkeypatch):
    _serve(monkeypatch, {"dir?dir=A:": _row("A.edf") + _foot(4)})
    rows, unread = ch.EzShare().listing_checked()
    assert [r["name"] for r in rows] == ["A.edf"] and unread == 3
    assert [r["name"] for r in ch.EzShare().listing_page()] == ["A.edf"]


def test_the_client_gives_no_count_for_a_page_that_is_no_listing(monkeypatch):
    _serve(monkeypatch, {"dir?dir=A:": "<html>Sign in</html>"})
    assert ch.EzShare().listing_checked() == (None, None)


def test_a_walk_over_a_row_it_cannot_read_is_an_error_and_fetches_the_rows_it_read(tmp_path, monkeypatch):
    no_size = '   2026- 7-26    6:42:26    <a href="download?file=LOST.edf"> LOST.edf</a>\n'
    _serve(monkeypatch, {"dir?dir=A:": _row("A.edf") + no_size + _foot(2), "file=A.edf": KB})
    st = ch.harvest(str(tmp_path))
    assert st["errors"] == ["card root: the footer counts 1 more entries than the rows that were read"]
    assert st["files"] == 1 and _files(tmp_path) == ["A.edf"]
    assert ch.outcome(st) == "error"


def test_a_walk_over_pages_whose_footers_agree_has_no_error(tmp_path, monkeypatch):
    _serve(monkeypatch, {"dir?dir=A:": _row("A.edf") + _foot(1), "file=A.edf": KB})
    st = ch.harvest(str(tmp_path))
    assert st["errors"] == [] and ch.outcome(st) == "ok"


# ── a listing that fails ────────────────────────────────────────────────────────────────────────────
def test_a_night_listing_that_fails_is_one_error_and_the_other_night_is_counted(tmp_path, monkeypatch):
    _serve(monkeypatch, _card(**{"%5C20260724": OSError("timed out")}))
    st = ch.harvest(str(tmp_path), retries=1)
    assert len(st["errors"]) == 1
    assert st["errors"][0].startswith("20260724: ") and "timed out" in st["errors"][0]
    assert (st["files"], st["nights"], st["night_keys"], st["nights_on_card"]) == (3, 1, ["20260725"], 2)
    assert _files(tmp_path) == ["DATALOG/20260725/B_BRP.edf", "SETTINGS/CS.json", "STR.edf"]


def test_a_DATALOG_listing_that_fails_keeps_the_root_files_and_counts_no_night(tmp_path, monkeypatch):
    _serve(monkeypatch, _card(**{"%5CDATALOG": OSError("reset")}))
    st = ch.harvest(str(tmp_path), retries=1)
    assert [e.split(":")[0] for e in st["errors"]] == ["DATALOG"]
    assert st["files"] == 2 and st["nights_on_card"] is None and st["nights"] == 0


def test_a_SETTINGS_listing_that_fails_does_not_end_the_walk_of_the_nights(tmp_path, monkeypatch):
    _serve(monkeypatch, _card(**{"%5CSETTINGS": OSError("reset")}))
    st = ch.harvest(str(tmp_path), retries=1)
    assert [e.split(":")[0] for e in st["errors"]] == ["SETTINGS"]
    assert st["nights"] == 2 and st["files"] == 3


def test_a_card_that_gives_no_root_listing_still_raises(tmp_path, monkeypatch):
    _serve(monkeypatch, {"dir?dir=A:": OSError("no route to host")})
    with pytest.raises(RuntimeError, match="no route to host"):
        ch.harvest(str(tmp_path), retries=1)
    assert _files(tmp_path) == []


# ── a size that is no number ────────────────────────────────────────────────────────────────────────
def test_a_size_that_is_no_number_is_an_unknown_size():
    assert ch.size_kb("1.2.3KB") == 0.0
    assert ch.size_kb(".B") == 0.0
    assert ch.size_kb("1.5KB") == 1.5


def test_a_row_whose_size_is_no_number_does_not_end_the_walk(tmp_path, monkeypatch):
    page = _row("ODD.edf", size="1.2.3KB") + _row("LATER.edf")
    _serve(monkeypatch, {"dir?dir=A:": page, "file=ODD.edf": KB, "file=LATER.edf": KB})
    st = ch.harvest(str(tmp_path))
    assert st["errors"] == [] and st["files"] == 2
    assert _files(tmp_path) == ["LATER.edf", "ODD.edf"]


# ── a name or an address that leaves its place ──────────────────────────────────────────────────────
@pytest.mark.parametrize("name", ["", ".", "..", "../x.edf", "a\\x.edf", "a\0.edf", "/etc/x"])
def test_a_name_that_is_no_plain_file_name_is_refused(name):
    assert ch.name_refusal(name) == f"{name!r}: not one path segment, so nothing was written"


@pytest.mark.parametrize("name", ["STR.EDF", "20260725_225058_BRP.edf", "a..b", "...", " x"])
def test_a_plain_file_name_is_not_refused(name):
    assert ch.name_refusal(name) is None


@pytest.mark.parametrize(
    ("base", "href", "leaves"),
    [
        ("http://192.0.2.1", "download?file=STR.EDF", False),
        ("http://192.0.2.1", "http://192.0.2.1/download?file=STR.EDF", False),
        ("http://192.0.2.1/", "dir?dir=A:%5CDATALOG", False),
        ("http://card.test", "HTTP://CARD.TEST/download?file=X", False),
        ("http://CARD.test", "http://card.test/download?file=X", False),
        ("http://192.0.2.1", "http://192.0.2.2/download?file=X", True),
        ("http://192.0.2.1", "https://192.0.2.1/download?file=X", True),
        ("http://192.0.2.1", "//other.test/x", True),
        ("http://192.0.2.1", "http://192.0.2.1:8080/x", True),
    ],
)
def test_an_address_leaves_the_card_when_its_scheme_or_host_differs(base, href, leaves):
    assert ch.href_leaves(base, href) is leaves


def test_a_file_name_with_a_parent_folder_writes_nothing_and_the_next_row_is_fetched(tmp_path, monkeypatch):
    dest = tmp_path / "dest"
    dest.mkdir()
    calls = []
    page = _row("../ESCAPED.txt", "download?file=ESC") + _row("A.edf")
    _serve(monkeypatch, {"dir?dir=A:": page, "file=ESC": KB, "file=A.edf": KB}, calls)
    st = ch.harvest(str(dest))
    assert st["errors"] == ["'../ESCAPED.txt': not one path segment, so nothing was written"]
    assert _files(tmp_path) == ["dest/A.edf"] and st["files"] == 1 and st["skipped"] == 0
    assert not any("file=ESC" in u for u in calls)


def test_a_file_address_on_a_different_host_is_refused_and_not_opened(tmp_path, monkeypatch):
    calls = []
    page = _row("X.edf", "http://other.test/download?file=X.edf") + _row("A.edf")
    _serve(monkeypatch, {"dir?dir=A:": page, "file=X.edf": KB, "file=A.edf": KB}, calls)
    st = ch.harvest(str(tmp_path))
    assert st["errors"] == ["'X.edf': refused, its address leaves the card"]
    assert _files(tmp_path) == ["A.edf"] and not any("other.test" in u for u in calls)


def test_the_name_is_judged_before_the_address(tmp_path, monkeypatch):
    _serve(monkeypatch, {"dir?dir=A:": _row("a/b.edf", "http://other.test/x")})
    st = ch.harvest(str(tmp_path))
    assert st["errors"] == ["'a/b.edf': not one path segment, so nothing was written"]


def test_a_folder_address_on_a_different_host_is_refused_and_not_opened(tmp_path, monkeypatch):
    calls = []
    page = _row("STR.EDF") + _dir("DATALOG", "http://other.test/dir?dir=A:%5CDATALOG")
    _serve(monkeypatch, {"dir?dir=A:": page, "file=STR.EDF": KB}, calls)
    st = ch.harvest(str(tmp_path))
    assert st["errors"] == ["DATALOG: refused, the address of the listing leaves the card"]
    assert st["nights_on_card"] is None and st["files"] == 1
    assert not any("other.test" in u for u in calls)


def test_a_card_at_a_base_address_of_the_house_network_reads_its_own_full_addresses(tmp_path, monkeypatch):
    page = _row("STR.EDF", "http://card.test/download?file=STR.EDF")
    _serve(monkeypatch, {"dir?dir=A:": page, "file=STR.EDF": KB})
    st = ch.harvest(str(tmp_path), base="http://card.test/")
    assert st["errors"] == [] and _files(tmp_path) == ["STR.edf"]
