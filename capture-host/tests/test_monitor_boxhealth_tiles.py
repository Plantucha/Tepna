# tepna-capture — tests/test_monitor_boxhealth_tiles.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The Overview box-health strip's Clock + CPAP tiles.

The strip is the page people actually watch; the clock facts (stratum, last sync, jitter, skew) and the
CPAP harvest verdict lived only in the Devices view. What must hold HERE, following
test_monitor_rate_staleness.py's discipline of EXECUTING the shipped JavaScript rather than scanning it:

* the CPAP tile goes through `cpapStatusLabel` — the ONE map the Devices card uses — and its label
  (which carries server-derived text: device names, the Wi-Fi profile) is entity-encoded before it
  reaches innerHTML. This is the same stored-XSS path test_monitor_escaping.py pinned for the Devices
  card, now at a second sink.
* absence rules: no `cpap.enabled` ⇒ no CPAP tile at all (an always-visible "—" invites the reading
  that the harvest ran and found nothing); no host_clock block ⇒ no Clock tile.
* `agoUtc` follows the Clock Contract: explicit regex + Date.UTC, and an unparseable stamp renders as
  NOTHING, never a fabricated age.
"""

import json
import os
import re
import shutil
import subprocess

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MON = os.path.join(HERE, "monitor.html")

PAYLOAD = "<img src=x onerror=alert(1)>"


def _extract():
    """`esc`, `agoUtc`, `cpapStatusLabel`, `cpapFaultSentence`, `renderBoxHealth` as executable source.

    ⚠️ A function `renderBoxHealth` CALLS must be listed here or the render dies with a ReferenceError
    rather than a wrong answer — which is how `cpapFaultSentence` announced itself when it was added."""
    src = open(MON, encoding="utf-8").read()
    m = re.search(r"^const esc = .*?;$", src, re.M)
    assert m, "esc() is gone from monitor.html — extraction is testing nothing"
    out = [m.group(0)]
    for name in ("agoUtc", "agoSecs", "cpapStatusLabel", "cpapFaultSentence", "renderBoxHealth"):
        fn = re.search(r"^function %s\(.*?^\}" % re.escape(name), src, re.M | re.S)
        assert fn, f"{name}() not found in monitor.html — extraction is testing nothing"
        out.append(fn.group(0))
    return "\n".join(out)


# The strip's two DOM nodes, stubbed: renderBoxHealth writes innerHTML/display, the test reads them.
_STUB = """
const els = {strip:{innerHTML:'',style:{}}, title:{style:{}}};
const $ = sel => sel === '#boxHealth' ? els.strip : els.title;
"""


def _render(args_js, now_ms=None):
    node = shutil.which("node")
    if not node:  # pragma: no cover - ubuntu-latest always has node; a dev box might not
        pytest.skip("node is not installed")
    clock = f"Date.now = () => {now_ms};\n" if now_ms is not None else ""
    prog = (
        _extract()
        + _STUB
        + clock
        + f"renderBoxHealth({args_js});\n"
        + "console.log(JSON.stringify(els.strip.innerHTML));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout.strip())


def _eval(expr, now_ms=None):
    node = shutil.which("node")
    if not node:  # pragma: no cover
        pytest.skip("node is not installed")
    clock = f"Date.now = () => {now_ms};\n" if now_ms is not None else ""
    prog = _extract() + _STUB + clock + f"console.log(JSON.stringify({expr}));"
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout.strip())


# ── the CPAP tile ────────────────────────────────────────────────────────────────────────────────────


def test_cpap_tile_appears_only_when_the_poller_is_enabled():
    out = _render("null, null, null, null, null, {enabled:true, state:'idle', at_hour:13}")
    assert "CPAP" in out and "Idle" in out
    for absent in ("null, null, null, null, null, null", "null, null, null, null, null, {enabled:false, state:'ok'}"):
        assert "CPAP" not in _render(absent), "a disabled/absent poller must render NO tile at all"


def test_cpap_tile_wording_comes_from_the_shared_map():
    """The tile's sub IS cpapStatusLabel's label — one map, two surfaces, no drift."""
    out = _render("null, null, null, null, null, {enabled:true, state:'ok', files:3, bytes:13002342, nights:1}")
    assert "✓ 3 files · 12.4 MB · 1 night" in out
    assert "OK" in out


def test_cpap_tile_barren_and_error_are_red_not_green():
    out = _render("null, null, null, null, null, {enabled:true, state:'barren'}")
    assert "Nothing found" in out and "var(--status-bad)" in out
    out = _render("null, null, null, null, null, {enabled:true, state:'error', detail:'harvest failed'}")
    assert "FAILED" in out and "var(--status-bad)" in out


def test_a_device_name_cannot_inject_a_tag_into_the_cpap_tile():
    """The same stored-XSS path test_monitor_escaping.py pins for the Devices card: device name ->
    cpap.detail -> label -> innerHTML, now at the Overview sink."""
    out = _render(
        "null, null, null, null, null, " + f"{{enabled:true, state:'waiting', detail:'streaming: {PAYLOAD}'}}"
    )
    assert "<img" not in out.lower(), f"a live tag reached the box-health strip: {out}"
    assert "&lt;img" in out, "the payload must be entity-encoded, not stripped — the text still shows"


# ── the Tonight (QC) tile ────────────────────────────────────────────────────────────────────────────


def test_a_partial_night_states_the_bound_of_the_gap_measure_it_shows():
    """TWO GAP MEASURES SIT ON THIS PAGE AND THEY ANSWER DIFFERENT QUESTIONS. QC names a capture
    session left out of the judged night; the Nights list's `N fragments` counts row-to-row holes
    inside ONE FILE. On 09-28 one stream read `no gaps in the night` beside `2 fragments`, both
    correct, with nothing on either surface saying so (residue 2026-09-29-two-gap-measures-one-surface).
    The tile now carries the bound it measured against and names the other measure's scope."""
    qc = (
        "{ok:false, missing:[], degraded:[], gaps_bound_s:3600, "
        "gaps:['23:10->01:40 150min gap; 1 later session(s), 9 rows, excluded from coverage [in-night]']}"
    )
    out = _render("null, " + qc)
    assert "Partial night" in out
    assert "a session splits at a gap over 60 min or at a daemon restart" in out
    assert "row holes inside one file" in out, "the other measure's scope is named where both are read"


def test_an_absent_bound_prints_no_bound_rather_than_a_typed_one():
    """§∅. The threshold is published by `nightqc`, so an older summary carries none — and a 60 min
    typed into the page would keep reading 60 after the constant moved."""
    out = _render("null, {ok:false, missing:[], degraded:[], gaps:['an earlier session is excluded']}")
    assert "Partial night" in out and "splits at a gap" not in out


# ── the Clock tile ───────────────────────────────────────────────────────────────────────────────────


def test_clock_tile_carries_stratum_sync_age_jitter_and_skew():
    clk = (
        "{absolute_ok:true, stratum:1, time_source:'chrony', last_sync_utc:'2026-07-26T01:07:19Z',"
        " jitter_us:2.3, chrony_skew_ppm:0.123, server:'192.168.0.123'}"
    )
    # 2026-07-26T01:07:19Z is 1785028039000 ms; render "now" 60 s later.
    out = _render(f"null, null, null, null, {clk}, null", now_ms=1785028039000 + 60000)
    assert "S1 · chrony" in out
    assert "synced 60s ago" in out
    assert "jitter 2.3 us" in out
    assert "skew 0.123 ppm" in out
    assert "via 192.168.0.123" in out
    assert "var(--status-ok)" in out


def test_clock_tile_says_unsourced_with_the_reason_when_not_disciplined():
    out = _render("null, null, null, null, {absolute_ok:false, reason:'network time is disabled'}, null")
    assert "unsourced" in out and "network time is disabled" in out
    assert "var(--status-caution)" in out


def test_clock_tile_absent_until_the_poller_has_run():
    assert "Clock" not in _render("null, null, null, null, null, null")


# ── agoUtc: the Clock Contract at the display boundary ───────────────────────────────────────────────


def test_ago_utc_is_explicit_parse_never_date_parse():
    """An unparseable stamp renders as NOTHING — never a fabricated age — and the parse is the explicit
    regex + Date.UTC, so a vendor-prose stamp cannot ride the browser's locale parser."""
    assert _eval("agoUtc('Sun Jul 26 01:07:19 2026')") == ""
    assert _eval("agoUtc(null)") == ""
    assert _eval("agoUtc('')") == ""
    src = _extract()
    fn = src[src.index("function agoUtc") : src.index("function cpapStatusLabel")]
    assert "Date.UTC" in fn and "Date.parse" not in fn


def test_ago_utc_scales_seconds_minutes_hours():
    t0 = 1785028039000  # 2026-07-26T01:07:19Z
    assert _eval("agoUtc('2026-07-26T01:07:19Z')", now_ms=t0 + 5000) == "5s ago"
    assert _eval("agoUtc('2026-07-26T01:07:19Z')", now_ms=t0 + 600000) == "10m ago"
    assert _eval("agoUtc('2026-07-26T01:07:19Z')", now_ms=t0 + 7200000) == "2.0h ago"


def test_ago_utc_clamps_a_future_stamp_to_zero_not_negative():
    """A stamp slightly ahead of the viewer's clock (NTP step between poll and render) must read 0s,
    never a negative age."""
    assert _eval("agoUtc('2026-07-26T01:07:19Z')", now_ms=1785028039000 - 3000) == "0s ago"


# ══ THE RE-PAIR ASK (2026-10-06) ═══════════════════════════════════════════════════════════════════
# On 2026-10-05 the AS11 refused our stored key from 10:01:17 and every 33 s poll after. The tile said
# `therapy: unknown · as of 19h ago` — identical to a CPAP switched off, a CPAP out of range, and a
# detector never enabled. On 2026-09-04 the same display covered ELEVEN HOURS of the same fault. The
# state was correct and no reader could act on it.


def test_a_REFUSED_READ_renders_its_own_sentence_and_never_the_re_pair_one():
    """The key exchange completed, so "re-pair" would send the reader to repair a key that works."""
    html = _render(
        "null, null, null, null, null, "
        "{enabled:true, state:'ok', files:5, fault_kind:'read-refused'}, "
        "{state:'unknown', age_s:68400, fresh:false}"
    )
    assert "the machine answered but did not give its state" in html, html
    assert "re-pair" not in html, html


def test_a_key_rejected_state_RENDERS_the_re_pair_sentence_on_the_tile():
    """The rendered strip, not the map in isolation: the sentence has to reach the HTML a reader sees.

    `fault_kind` is classified SERVER-side (`as11_pull.fault_kind`) and arrives in the verbatim `cpap`
    block, so the page maps a known enum to a sentence and derives nothing."""
    html = _render(
        "null, null, null, null, null, "
        "{enabled:true, state:'ok', files:5, fault_kind:'key-rejected'}, "
        "{state:'unknown', age_s:68400, fresh:false}"
    )
    assert "re-pair" in html, html
    assert "refused our pairing key" in html, html
    # 🔴 AND IT MUST BE STYLED AS A WARNING, WHICH TAKES **TWO** ASSERTIONS. `.bad` in monitor.html is
    # ALWAYS parent-scoped (.batt.bad, .rssi.bad, .clk.bad, .nfr.bad) with no generic rule, so a
    # `sub bad` div renders in the ordinary grey unless `.ov-stat .sub.bad` exists — a warning that must
    # be acted on would read as one more detail.
    #
    # ⚠️ I FIRST ASSERTED ONLY THE CLASS AND CLAIMED IN THIS COMMENT THAT IT KEPT THE CSS RULE ALIVE.
    # It does not: I deleted the rule and all 13 tests stayed green, because the class is in the HTML
    # either way. The rendered markup and the stylesheet are two facts, and the rig executes JS without a
    # CSS engine — so the rule is checked the only way it can be here, as text in the shipped file.
    assert 'class="sub bad"' in html, html
    assert ".ov-stat .sub.bad{" in open(MON, encoding="utf-8").read(), (
        "the `.ov-stat .sub.bad` rule is gone — the ask still renders, in the ordinary grey, as one more "
        "detail rather than a warning"
    )


def test_the_PAGE_KEY_matches_the_SERVER_constant():
    """Two spellings of one string. `monitor.html` cannot import `as11_pull`, so the page carries the
    literal — and if either side is renamed alone, the tile goes silent on the exact fault it exists to
    surface with nothing failing. Pinned rather than trusted, the same idiom as `bluez_wedge`'s pin."""
    import as11_pull

    assert as11_pull.KEY_REJECTED in _extract(), (
        "monitor.html's map no longer carries %r — the page and the classifier have drifted" % as11_pull.KEY_REJECTED
    )


def test_a_tile_with_no_fault_renders_NO_ask():
    """The control, and the half that keeps the warning worth reading: an ask shown when it is not owed
    becomes decoration an operator learns to skip.

    All four non-states are checked, because each reaches the map by a different route: a healthy
    machine, an UNDISCRIMINATED fault (`fault_kind: null` — what the classifier publishes when it cannot
    tell), an unknown kind, and a block with no such key at all."""
    for cpap in (
        "{enabled:true, state:'ok', files:5}",
        "{enabled:true, state:'ok', files:5, fault_kind:null}",
        "{enabled:true, state:'ok', files:5, fault_kind:'something-else'}",
        "{enabled:true, state:'error', detail:'harvest failed'}",
    ):
        html = _render("null, null, null, null, null, " + cpap + ", null")
        assert "re-pair" not in html, cpap
        assert 'class="sub bad"' not in html, cpap


# ── Tonight (QC) between nights ───────────────────────────────────────────────────────────────────────
# Owner 2026-10-12 16:41 EDT: the tile read "11 gaps" in the daytime with nobody wearing anything. A
# synthetic 16 h band as absolute UTC seconds, the shape nightqc publishes as `night_window`.
_BAND_END = 1_700_056_800
_QC_ALL_MISSING = {
    "night": "2026-01-02",
    "ok": False,
    "missing": ["Ring-A:spo2", "Strap-B:ecg"],
    "degraded": [],
    "gaps": [],
    "night_window": {"begin": _BAND_END - 16 * 3600, "end": _BAND_END},
}


def _qc_tile(qc, heartbeat_ms):
    return _render(f"null, {json.dumps(qc)}, null, null, null, null, null, {json.dumps(heartbeat_ms)}")


def test_after_the_judged_band_closes_the_tile_says_between_nights_not_gaps():
    html = _qc_tile(_QC_ALL_MISSING, (_BAND_END + 6 * 3600) * 1000)
    assert "Between nights" in html
    assert "gap" not in html
    assert "var(--border2)" in html and "var(--status-caution)" not in html


def test_inside_the_band_missing_streams_still_read_as_gaps():
    html = _qc_tile(_QC_ALL_MISSING, (_BAND_END - 1) * 1000)
    assert "2 gaps" in html and "Between nights" not in html
    assert "var(--status-caution)" in html


def test_the_band_end_itself_is_between_nights():
    assert "Between nights" in _qc_tile(_QC_ALL_MISSING, _BAND_END * 1000)


@pytest.mark.parametrize("heartbeat", [None, "x"])
def test_no_box_clock_never_guesses_between(heartbeat):
    assert "2 gaps" in _qc_tile(_QC_ALL_MISSING, heartbeat)


@pytest.mark.parametrize("window", [None, {"begin": 0}, {"begin": 0, "end": None}])
def test_no_band_end_never_guesses_between(window):
    qc = dict(_QC_ALL_MISSING, night_window=window)
    assert "2 gaps" in _qc_tile(qc, (_BAND_END + 6 * 3600) * 1000)


def test_a_complete_night_after_its_band_reads_between_not_complete():
    qc = dict(_QC_ALL_MISSING, ok=True, missing=[], total_rows=10)
    html = _qc_tile(qc, (_BAND_END + 60) * 1000)
    assert "Between nights" in html and "Complete" not in html


def test_the_page_passes_the_box_heartbeat_to_the_tile():
    src = open(MON, encoding="utf-8").read()
    # The GATT block joined the same call, so this pin names both. A ninth argument is the
    # back-compatible shape: new params last, and the tile reads `gatt` as null on a daemon
    # that predates the block (GATT-HANDLE-MAP §1.1).
    assert "s.cpap_live, s.heartbeat_ms, s.gatt);" in src


# ── the GATT tile (GATT-HANDLE-MAP §1.1 — visibly, never silently) ───────────────────────────────────
def _gatt_tile(gatt):
    return _render("null, null, null, null, null, null, null, null, " + json.dumps(gatt))


def test_no_gatt_block_renders_NO_gatt_tile():
    """A daemon that predates the block sends nothing, and an always-visible empty card would teach the
    reader that the box recorded no table. Absence of the block is absence of the card."""
    assert "GATT table" not in _gatt_tile(None)


def test_a_unit_with_NO_DATABASE_HASH_reads_NO_HASH_and_joins_a_COUNT():
    """The fallback to the UUID path is correct and silent, so the card is the only place it shows."""
    html = _gatt_tile(
        {
            "store": "loaded",
            "units": {
                "AA:BB:CC:DD:EE:FF": {"db_hash": None, "chars": 24, "source": "connect-snapshot"},
                "11:22:33:44:55:66": {"db_hash": "a1b2c3d4e5f60718", "chars": 31, "source": "probe"},
            },
        }
    )
    assert "GATT table" in html
    assert "2 units" in html
    assert "1 without a hash" in html
    assert "no hash" in html
    assert "a1b2c3d4" in html and "a1b2c3d4e5f60718" not in html, "the hash is a prefix, never a wall"
    assert "24 chars" in html and "31 chars" in html


def test_an_UNREADABLE_store_does_not_read_as_a_FRESH_BOX():
    """∅ The loader clears the map on any corrupt payload, so both hold no unit. The word is the only
    thing that separates them, and a count alone would report the same number for each."""
    rotten = _gatt_tile({"store": "unreadable", "units": {}})
    assert "store: unreadable" in rotten
    assert "no unit recorded" in rotten
    fresh = _gatt_tile({"store": "absent", "units": {}})
    assert "store: absent" in fresh
    assert "unreadable" not in fresh


def test_a_unit_address_reaching_the_card_is_ENTITY_ENCODED():
    """Same stored-path discipline as the CPAP tile: the address rides from the daemon's store into
    innerHTML, so it goes through `esc` before it gets there."""
    html = _gatt_tile({"store": "loaded", "units": {PAYLOAD: {"db_hash": None, "chars": 1, "source": "x"}}})
    assert PAYLOAD not in html
    assert "&lt;img" in html
