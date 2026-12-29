"""CPAP auto-harvest — pull a ResMed card image off an ez Share Wi-Fi SD adapter.

Executes `CPAP-AUTOHARVEST-2026-07-26-BRIEF.md`. CPAP joins Tepna as FILES, not a BLE stream
(`how-to-collect/cpap-edf.md`, `CPAPDEX-PHASE9-FOLLOWUPS §2`) — so this is a file harvester, not a
`capture.py` device runner. It has no BLE surface and never touches the adapter or the connect lock.

WHY IT IS SHAPED LIKE THIS
  • Once daily, in a fixed window, ONLY while nothing is streaming. The upstream projects poll every
    65 s–15 min; that is actively wrong here. The card is 2.4 GHz-only, and `CAPTURE-HOST §5` names
    2.4 GHz contention a first-order risk against the four BLE links this box holds all night. A pull
    during capture would put a Wi-Fi transmitter beside the bed, in-band, competing with exactly the
    links whose RSSI margin is the documented failure mode (`VIGIL-OVERNIGHT-FINDINGS`, ~110 min lost).
  • 13:00, NOT the 09:00 first proposed. Measured on the real card across the 14 most recent nights,
    last-write time ran 08:35 → 12:02, median 08:56, with 6/14 nights STILL WRITING after 09:00 — and
    the late files are the big ones. On 20260725 `CSL`/`EVE` landed 03:50/06:42 but `PLD`, `SA2` and
    `BRP` (the 25 Hz flow waveform CPAPDex exists to read) all landed at 10:10. A 09:00 pull that night
    would have taken two small files, missed the waveform, and REPORTED SUCCESS.
  • Everything bounded. Same discipline `VIGIL-DEEP-ANALYSIS §2` imposed on BLE awaits: the card drops
    requests under sustained load, so every fetch has a timeout, capped retries, and the whole run has a
    wall-clock cap. An unbounded harvester wedged mid-run is a task that silently never returns.

The pure functions (parse_listing / should_fetch / due_now / short_read) carry the logic and are unit
tested; the IO is a thin shell around them.
"""

from __future__ import annotations

import datetime as _dt
import html as _html
import logging
import os
import re
import subprocess
import time
import urllib.parse
import urllib.request
from typing import Any

import helper_path
import proc_util
import telemetry
import wifi_join

log = logging.getLogger("cpap")

DEFAULT_BASE = "http://192.168.4.1"
DEFAULT_IGNORE = ("JOURNAL.JNL", "ezshare.cfg", "System Volume Information")

# A listing row puts mtime and size BEFORE the anchor, and the real filename INSIDE it:
#     2026- 7-26    3:50:50           1KB  <a href="…202607~1.EDF"> 20260725_225050_CSL.edf</a>
# The naive "anchor label + following text" pairing shifts every file's metadata by one row. It looks
# entirely plausible and is wrong — it produced a bogus throughput figure during Phase 0. Note the
# embedded spaces in the date/time, and the `Total Entries: N Total Size: NKB` footer that must NOT be
# taken for a file. Anchor-first parsing is the bug; metadata-first is correct.
_ROW = re.compile(
    r"(\d{4}-\s*\d{1,2}-\s*\d{1,2})\s+(\d{1,2}:\s*\d{1,2}:\s*\d{1,2})\s+"
    r'(&lt;DIR&gt;|[\d.]+\s*[KMG]?B)\s*<a\s+href="([^"]+)"[^>]*>\s*(.*?)\s*</a>',
    re.I | re.S,
)

_NIGHT = re.compile(r"\d{8}")

# The footer every listing page ends with, an empty directory included. A page with no row and no footer
# is some other page: a captive portal, or a router's catch-all answer.
_FOOTER = re.compile(r"Total\s+Entries:\s*(\d+)", re.I)

# The name of the first listing in the walk. A failure there is the card that does not answer.
CARD_ROOT = "card root"


# ── pure ────────────────────────────────────────────────────────────────────────────────────────────
def parse_listing(text: str, ignore=DEFAULT_IGNORE) -> list[dict]:
    """Rows from one ez Share HTML directory listing. `.`/`..` and the ignore list are dropped."""
    out = []
    for d, tm, sz, href, lbl in _ROW.findall(text or ""):
        name = _html.unescape(re.sub("<[^>]+>", "", lbl)).strip()
        if name in (".", "..") or name in ignore:
            continue
        out.append(
            {
                "name": name,
                "href": _html.unescape(href),
                "mtime": f"{d.replace(' ', '')} {tm.replace(' ', '')}",
                "size": _html.unescape(sz).strip(),
                "isdir": "DIR" in sz,
            }
        )
    return out


def is_listing_page(text: str) -> bool:
    """Is this page an ez Share directory listing? PURE. F2 (Tern batch 42): `parse_listing` gives []
    for an empty directory AND for a page that is no listing at all, so a 200 from a captive portal read
    as an empty card. A listing has a row or the `Total Entries:` footer; any other page has neither."""
    return bool(_ROW.search(text or "") or _FOOTER.search(text or ""))


def unread_rows(text: str) -> "int | None":
    """How many entries the footer counts that no row was read for. PURE. None when the page has no
    footer, because then nothing states how many rows there were.

    THE FOOTER COUNTS EACH ROW OF THE PAGE, the `.` and `..` rows included: the stored page of night
    20260725 says `Total Entries: 7` over 5 files and those 2 rows. `_ROW` needs a size token, so a
    row with no size, or with a size such as `1,024KB`, matched nothing and left no record: the walk
    read `ok` over a file it never fetched. Only a footer ABOVE the row count is reported. One stored
    page is the evidence for what the footer counts, so a footer below the count convicts nothing."""
    m = _FOOTER.search(text or "")
    if not m:
        return None
    return max(0, int(m.group(1)) - len(_ROW.findall(text or "")))


def href_leaves(base: str, href: str) -> bool:
    """Does this address from the listing point away from the card? PURE. `urljoin` accepts a full
    address, so a row can name any host. The real card writes full addresses of its own host."""
    b, u = urllib.parse.urlsplit(base), urllib.parse.urlsplit(urllib.parse.urljoin(base + "/", href))
    return (u.scheme.lower(), u.netloc.lower()) != (b.scheme.lower(), b.netloc.lower())


def outcome(res: dict) -> str:
    """The one reading of a harvest blob: `error`, `partial`, `barren` or `ok`. PURE. The manual pull
    in webmon.py reads it (F2, Tern batch 42), with the same order as the nightly loop in capture.py.
    A deadline-cut walk is `partial`, never `barren`: the walk did not finish, so it cannot say the card
    is empty (H1)."""
    if res["short"] or res["errors"]:
        return "error"
    if res["partial"]:
        return "partial"
    if res["files"] == 0 and res["skipped"] == 0:
        return "barren"
    return "ok"


def size_kb(s: str) -> float:
    """The listing's human size as KB. Tolerates '2229KB', '1.5MB', '2.5GB', '832B', ''.

    `G` used to be missing here while `_ROW`'s own regex ACCEPTS `[KMG]?B` — producer and consumer
    disagreeing inside one file (CAPTURE-HOST-DEEP-AUDIT §E3). A `2.5GB` row fell through to the
    bytes branch and became 0.0024 KB, so a complete download read as an enormous over-read and the
    file was re-fetched forever. Latent on the real ResMed card, whose listing is integer-KB throughout
    (largest observed 2613 KB) — but the card is not the only thing this parser will ever meet."""
    digits = "".join(c for c in (s or "") if c.isdigit() or c == ".")
    if not digits:
        return 0.0
    try:
        v = float(digits)
    except ValueError:
        # `_ROW` accepts `[\d.]+`, so `1.2.3KB` and `.KB` give a row. A number that does not read is
        # no size, and `should_fetch` and `short_read` have an arm for that. Before, the raise left
        # `harvest` and ended the whole walk (Rook H2, Tern #24912).
        return 0.0
    u = (s or "").upper()
    if "G" in u:
        return v * 1024 * 1024
    if "M" in u:
        return v * 1024
    if "K" in u:
        return v
    return v / 1024 if "B" in u else v


# A printed zero: `0KB`, `0B`, `0 MB`. An empty size and a number that does not read are not zeros.
_ZERO_SIZE = re.compile(r"0+\s*[KMG]?B", re.I)


def lists_empty(s: str) -> bool:
    """True when the listing PRINTED a zero size. PURE. `size_kb` answers 0.0 for an absent size and for
    a number it cannot read too, so it cannot tell "the card says empty" from "the card says nothing".
    The card rounds its sizes up (`size_window_kb`), so a printed zero is a file of 0 bytes."""
    return _ZERO_SIZE.fullmatch(s.strip()) is not None


def local_name(name: str) -> str:
    """On-disk name. `STR.EDF` MUST become `STR.edf`: the card serves the 8.3 uppercase form and both
    OSCAR and the `resmed-edf` adapter expect lowercase. On a case-sensitive filesystem the wrong case
    yields a night with per-session EDFs and NO summary — which reads as partial data, not as a bug."""
    return "STR.edf" if name.upper() == "STR.EDF" else name


# A separator or a control character in a listed file name. `\x00-\x1f` and `\x7f` are the C0 set and DEL.
_NOT_ONE_SEGMENT = re.compile(r"[/\\\x00-\x1f\x7f]")


def name_refusal(name: str) -> str | None:
    """Why the listed file name `name` must not reach the disk, or None when it is one path segment.

    PURE. The harvest joins the listed name under its destination, so a file name must be one
    path segment and nothing else (Tern #24912). The ROW stays in the listing: a row that went
    away with no error would read as a complete night. The caller names the refusal in `errors`."""
    if name in ("", ".", "..") or _NOT_ONE_SEGMENT.search(name):
        return f"{name!r}: not one path segment, so nothing was written"
    return None


def size_tolerance_kb(s: str) -> float:
    """How far a file may legitimately differ from the size the listing PRINTED, in KB.

    ONE tolerance, shared by `should_fetch` and `short_read` — they used to carry different ones and the
    gap between them was a hole (CAPTURE-HOST-DEEP-AUDIT §C5). The skip test allowed
    `max(1.0, want*0.02)`; the truncation detector flagged only `> max(2.0, want*0.05)`. Since 5 % > 2 %,
    every truncation the detector could SEE was one the resume logic would re-fetch anyway, and the
    whole 0-2 % band was invisible to both: a truncated EDF was accepted, reported ok, and skipped
    forever.

    The percentage was the mistake. It was justified as "the listing reports rounded KB", but that error
    is bounded by the QUANTIZATION OF THE PRINTED NUMBER, not by the file's size — a value shown as
    `2229KB` is exact to ±0.5 KB whether the file is 2 KB or 2 GB. Scaling it with the file is what
    opened the hole: 44.6 KB of slack on a 2229 KB BRP.edf. So the tolerance is read off the string's own
    precision, half its last displayed digit. For the real ResMed card (integer KB throughout) that is
    0.5 KB; a `1.5MB` row would get the 51.2 KB it genuinely deserves.

    The correct sibling was already one module over: `pull_session.py:145` gates its skip on EXACT
    equality."""
    txt = (s or "").strip()
    digits = "".join(c for c in txt if c.isdigit() or c == ".")
    if not digits:
        return 0.0
    dec = len(digits.split(".", 1)[1]) if "." in digits else 0
    quantum = 10.0 ** (-dec)  # in whatever unit the listing used
    u = txt.upper()
    if "M" in u:
        quantum *= 1024.0
    elif "G" in u:
        quantum *= 1024.0 * 1024.0
    elif "K" not in u and "B" in u:
        quantum /= 1024.0
    return max(quantum / 2.0, 1e-3)  # a byte of float slack, never a percentage


def size_window_kb(s: str) -> tuple[float, float]:
    """The (low, high] KB range a COMPLETE file may occupy, given what the listing printed.

    THE CARD CEILS. It does not round to nearest, and assuming it did rejected roughly half of every
    file it ever served. Measured on the real card 2026-07-28, ten files, listing vs Content-Length —
    `listed == ceil(bytes/1024)` in all ten:

        CSL      1 KB      832 B  =    0.81 KB   ceil 1
        EVE      2 KB     1344 B  =    1.31 KB   ceil 2   <- rejected as "short" under +/-0.5
        PLD    204 KB   208776 B  =  203.88 KB   ceil 204
        BRP   2229 KB  2281784 B  = 2228.30 KB   ceil 2229 <- rejected
        BRP     25 KB    25032 B  =   24.45 KB   ceil 25   <- rejected

    The old model was symmetric — `|have - printed| <= half the last displayed digit`. Its reasoning
    (quantization of the PRINTED number, never a percentage) was right and is kept; only the rounding
    direction was wrong. Under ceil a complete file may be up to a whole quantum SMALLER than printed
    and can never be larger, so the window is ASYMMETRIC: `(P - q, P]`.

    That asymmetry is the safety property, not a detail. It stays tight on the high side, and on the
    low side it admits exactly the values ceil could have produced — nothing more. A symmetric `P +/- q`
    would open a band above P where a genuinely corrupt file could pass, which is the §C5 hole this
    family of functions exists to close."""
    printed = size_kb(s)
    q = size_tolerance_kb(s) * 2.0  # the quantum itself, not half of it
    if printed <= 0:
        return (0.0, 0.0)
    return (printed - q, printed + 1e-6)  # (low, high] with a float epsilon on the boundary


def reap_stale_part(dest_path: str, st: dict | None = None) -> bool:
    """Remove a `.part` that is byte-identical to the real file sitting beside it.

    RESIDUE FROM THE CEIL BUG. While the listing was read as round-to-nearest, a complete download was
    rejected AFTER being written, leaving a `.part` next to a real file that was already correct — 485
    of them, 246 MB, every one verified byte-identical with `cmp` on the box. They are unreachable by
    the promotion path in `fetch()`, because `should_fetch` now correctly SKIPS those files and fetch
    is never called at all. So they are reaped here, on the skip path, where the pair is already known.

    ONLY on an exact byte match, and only when the real file exists. A `.part` that DIFFERS may be an
    interrupted download whose bytes are the only ones we have — deleting that would destroy the very
    evidence the `.part` convention exists to preserve. Compared in chunks so a 2.6 MB waveform does not
    have to be held twice in memory."""
    tmp = dest_path + ".part"
    if not (os.path.exists(tmp) and os.path.exists(dest_path)):
        return False
    try:
        if os.path.getsize(tmp) != os.path.getsize(dest_path):
            return False
        with open(tmp, "rb") as a, open(dest_path, "rb") as b:
            while True:
                ca, cb = a.read(65536), b.read(65536)
                if ca != cb:
                    return False
                if not ca:
                    break
        os.unlink(tmp)
    except OSError:  # unreadable or vanished — leave it alone
        return False
    if st is not None:
        st["reaped"] = st.get("reaped", 0) + 1
    return True


def should_fetch(entry: dict, dest_path: str) -> bool:
    """Skip-if-present on name + size. Makes the steady state nearly free (one night ≈ 2.5 MB ≈ 20 s) and
    lets an interrupted backfill resume. A file that is present but the WRONG size is re-fetched, not
    trusted — see `size_window_kb` for what "wrong" means, why it is not a percentage, and why it is
    not symmetric either."""
    # ONE READ OF THE ROW'S SIZE, normalised here and used twice below. The earlier form passed
    # `entry.get("size", "")` to each helper, and that `""` default is invisible to every input:
    # `size_kb` and `size_tolerance_kb` each read their own argument as `(s or "")`. The gate
    # reported eight survivors across this pair of functions for exactly that reason. `or ""`
    # keeps one boolean operator a test can kill, and it hands mypy a `str` as the helpers declare.
    sz = entry.get("size") or ""
    want = size_kb(sz)
    if not os.path.exists(dest_path):
        return True
    if want <= 0:
        # A SIZE-LESS LISTING CANNOT CONVICT A PRESENT FILE — with the one exception that needs no
        # size: a 0-byte file holds no capture. Before this arm the card's occasional size-less row
        # kept a 0-byte destination file forever, because every later run read it as present and
        # unjudgeable (row `2026-12-02-cpap-harvest-trusts-a-size-less-listing-over-an-empty-file`).
        # A printed `0KB` is a size, and the 0-byte file matches it, so that pair is complete.
        return os.path.getsize(dest_path) == 0 and not lists_empty(sz)
    have = os.path.getsize(dest_path) / 1024.0
    lo, hi = size_window_kb(sz)
    return not (lo < have <= hi)


def short_read(entry: dict, got_bytes: int, content_length: int | None = None) -> bool:
    """True when a download is smaller than the listing promised — i.e. the card truncated under load. A
    short read is NOT a valid file; accepting one writes a corrupt EDF that parses far enough to look
    real. Same class as the part-decoded PMD frame in `VIGIL-HARDENING-III §1`.

    Shares `size_tolerance_kb` with `should_fetch` by construction, so the two can no longer disagree
    about what counts as complete. Scope of the silent path this closes: it exists only where the card
    frames the body by connection-close. With a declared `Content-Length`, urllib raises
    `IncompleteRead`, `_get` retries, and the failure already lands in `st['errors']` with the file
    absent.

    `content_length`, when the caller has it, settles the question outright — see below. None is a
    length the server did not declare. A declared 0 is a measured value, and it is enough for an empty
    body only when the listing prints a zero too: one of the two alone can be a fault of the card."""
    # CONTENT-LENGTH FIRST, because it is EXACT and this card sends it. The listing prints a
    # ceil-rounded KB string ("104KB" for 105810 bytes); comparing received bytes against display text
    # is what made half of every download look truncated. When the server has declared the exact
    # length there is no rounding question to model — either we got it all, or it really is short.
    if content_length is not None and content_length > 0:
        return got_bytes < content_length
    sz = entry.get("size") or ""  # one read, no hidden default — see `should_fetch`
    if content_length == 0 and got_bytes == 0 and lists_empty(sz):
        return False
    want = size_kb(sz)
    if want <= 0:
        # The same exception as `should_fetch`, on the body this time. With no declared length and no
        # listed size, 0 bytes is the one read that needs neither number to read short.
        return got_bytes == 0
    lo, hi = size_window_kb(sz)
    return not (lo < got_bytes / 1024.0 <= hi)


def due_now(now: _dt.datetime, at_hour: int, last_run_date, window_h: int = 2) -> bool:
    """Fire once per calendar day, inside a BOUNDED WINDOW [at_hour, at_hour+window_h).

    A floor (`now.hour >= at_hour`) was wrong and shipped once. It made every restart after the hour
    consider itself due — observed live 2026-07-26: a 19:25 restart re-armed a 13:00 job, and because a
    deferral deliberately does not consume the day, it then retried every 60 s. The only thing holding
    it was the streaming interlock, so it would have fired the moment the sensors came off at bedtime —
    starting a 2.4 GHz transfer at the START of a night, which is the exact contention this schedule
    exists to avoid (measured cost: 5-7 dB and 17 reconnects across three sensors).

    A window makes "a missed day self-heals" honest: it heals TOMORROW, in the window, rather than at
    whatever hour the box happened to restart.

    THE WINDOW WRAPS MIDNIGHT (CAPTURE-HOST-DEEP-AUDIT §E4). `at_hour <= h < at_hour + window_h` is
    arithmetic on a value that is modulo 24, so a window starting late in the day was silently clipped
    at 23:59. With the shipped `window_h=2` the only reachable clip is `at_hour: 23`, which got a
    1-hour window instead of two; the default 13 is unaffected. The once-per-day key stays the
    window's START date, so an 00:30 firing of a 23:00 window still consumes the 23rd, not the 24th —
    otherwise a wrapped window could fire twice."""
    d = window_start_date(now, at_hour, window_h)
    return d is not None and last_run_date != d


def window_start_date(now: _dt.datetime, at_hour: int, window_h: int = 2):
    """The DATE of the window `now` falls in, or None if it falls in none.

    Exposed because the caller has to record the same thing `due_now` compares against. Recording
    `now.date()` would be wrong for a wrapped window: a 23:00 window firing at 00:30 would stamp the
    24th while `due_now` asks about the 23rd, so it would be due again a minute later, forever."""
    delta = (now.hour - int(at_hour)) % 24
    if delta >= int(window_h):
        return None
    return (now - _dt.timedelta(hours=delta)).date()


def nights_for(scope: str, now: _dt.datetime) -> "set[str] | None":
    """Night folders (YYYYMMDD) for a manual pull. None means "every night on the card", which combined
    with skip-if-present IS "all missing" — the harvester never re-fetches what it already holds.

    Dated from `now` rather than read off the card: a night folder is stamped with its START date, so
    last night is yesterday's folder — and today's exists too once a nap or an early session is written.
    Both are included so "last night" cannot miss a session that straddles the boundary."""
    if scope == "missing":
        return None
    days = 2 if scope == "last" else 8  # 'last' = yesterday+today; 'week' = 7 nights + today
    return {(now.date() - _dt.timedelta(days=i)).strftime("%Y%m%d") for i in range(days)}


def is_night_dir(entry: dict) -> bool:
    return bool(entry.get("isdir")) and bool(_NIGHT.fullmatch(entry.get("name", "")))


# What `blocking_devices` names when no device table was read. It is no device name.
DEVICE_TABLE_UNREAD = "device table (not read)"


def blocking_devices(status_devices: "dict | None") -> list[str]:
    """Devices actually STREAMING, which must stop the harvest. Returns names so a skip can say WHICH.

    `connected` alone is NOT streaming, and blocking on it was wrong. A sensor on its charger reports
    connected=True while producing nothing: the Verity refuses PMD outright ("charging — PMD streams
    unavailable") and the ring reports worn=False on the dock. Observed 2026-07-26 — every sensor was
    docked and idle, yet the manual pull still refused with "streaming: Polar Verity Sense, Wellue
    O2Ring-S". The gate was unreachable on any evening the sensors were charging, which is precisely
    when a pull is safest.

    The rule this encodes: a harvest is unsafe when a radio is carrying real sample traffic near the
    body, not merely when a link exists. A charging device cannot be on a body."""
    # Single-sourced on `telemetry.on_body` so the rule cannot drift from its other caller. Blocks on
    # UNKNOWN as well as on-body: refusing a harvest costs a retry, and this side can afford that.
    # NO TABLE IS UNKNOWN, AND UNKNOWN BLOCKS. `None` read as `{}` before, so an absent table permitted
    # the pull, against the line above. An empty table is a true "no device" and permits it.
    if status_devices is None:
        return [DEVICE_TABLE_UNREAD]
    out = [name for name, st in status_devices.items() if telemetry.on_body(st) is not False]
    return sorted(out)


# ── ONE READER OF THE CARD ──────────────────────────────────────────────────────────────────────────
# Two tasks of one daemon read the card: the scheduled harvest (`capture._cpap_loop`) and the manual pull
# of the monitor (`webmon.cpap_pull`). Each tears the card's Wi-Fi down when it ends, so the first to
# finish cut the other. One claim for both, taken and released on the event loop. The published `state`
# cannot be that claim: the scheduled harvest writes `error` before it has released the radio.
CARD_SCHEDULED = "the scheduled harvest"
CARD_MANUAL = "a manual pull"
_card: dict[str, str | None] = {"holder": None}


def card_holder() -> str | None:
    """The name of the task that reads the card now, or None."""
    return _card["holder"]


def claim_card(who: str) -> str | None:
    """Take the card for `who`. None means it is taken; else the answer names who already holds it."""
    held = _card["holder"]
    if held is None:
        _card["holder"] = who
    return held


def release_card(who: str) -> None:
    """Give the card back. A task releases its own claim only, never the claim of the other one."""
    if _card["holder"] == who:
        _card["holder"] = None


# ── IO ──────────────────────────────────────────────────────────────────────────────────────────────
class ShortRead(RuntimeError):
    """A download smaller than the listing promised. Its own type so the harvester can tell a truncated
    body (retry next run; the `.part` is still on disk) from a transport failure."""


def reachable(base: str = DEFAULT_BASE, timeout: float = 5.0) -> bool:
    """Is the card ALREADY answering at `base`? One short, unretried, unprivileged GET.

    WHY THIS EXISTS. The harvest's only privileged work is joining the card's own Wi-Fi AP: `ip link`,
    `wpa_supplicant`, `wpa_cli`, `ip addr add`, and the teardown — all `sudo -n`, all needing sudoers
    entries that a stock box does not have. The DOWNLOAD itself is a plain unauthenticated HTTP GET and
    has never needed a privilege. Observed 2026-07-28: the 13:00 run died at `sudo -n mkdir -p` with
    "interactive authentication is required" and skipped the day, with the previous night's therapy data
    sitting one HTTP request away.

    An ez Share card does not have to be an access point. Put it in station mode and it joins the house
    network like any other client, at which point the box reaches it over the wired uplink and the entire
    privileged branch is dead code for that deployment. This probe is what lets the same build serve both:
    if the card answers, associate nothing.

    Deliberately NOT retried and deliberately short. This is a routing question — "can I already see it"
    — not a transfer, and a slow answer here is a no. The real client keeps its own retries for the
    fetches that matter."""
    try:
        req = urllib.request.Request(base.rstrip("/") + "/dir?dir=A:", method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return 200 <= getattr(r, "status", 200) < 400
    except Exception:  # noqa: BLE001 — unreachable is the answer, not an error
        return False


class EzShare:
    """Thin bounded HTTP client for the card. Every request has a timeout and capped retries."""

    def __init__(
        self,
        base: str = DEFAULT_BASE,
        timeout: float = 20.0,
        retries: int = 5,
        delay: float = 0.15,
        ignore=DEFAULT_IGNORE,
    ):
        self.base, self.timeout, self.retries, self.delay = base.rstrip("/"), timeout, max(1, retries), delay
        self.ignore = tuple(ignore)

    def _get(self, url: str, want_length: bool = False):
        """Bytes, or (bytes, declared_length) when `want_length` — the exact size the server promised,
        which beats the listing's ceil-rounded display string for deciding completeness. The length is
        None when the server declared none, or none that reads. A declared 0 stays 0."""
        for attempt in range(self.retries):
            try:
                with urllib.request.urlopen(url, timeout=self.timeout) as r:
                    body = r.read()
                    if want_length:
                        try:
                            return body, int(r.headers.get("Content-Length"))
                        except (TypeError, ValueError):  # a server that declares nothing usable
                            return body, None
                    return body
            except Exception as e:  # noqa: BLE001 — every transport error is retryable
                last = e
                time.sleep(0.4 * (attempt + 1))
        raise RuntimeError(f"{url}: {last}")

    def listing(self, href: str = "dir?dir=A:") -> list[dict]:
        url = urllib.parse.urljoin(self.base + "/", href)
        return parse_listing(self._get(url).decode("utf-8", "replace"), self.ignore)

    def listing_page(self, href: str = "dir?dir=A:") -> "list[dict] | None":
        """The rows of one listing, or None when the page that answered is no listing (F2)."""
        return self.listing_checked(href)[0]

    def listing_checked(self, href: str = "dir?dir=A:") -> "tuple[list[dict] | None, int | None]":
        """`listing_page`, with the count of footer entries that no row was read for (`unread_rows`)."""
        url = urllib.parse.urljoin(self.base + "/", href)
        text = self._get(url).decode("utf-8", "replace")
        if not is_listing_page(text):
            return None, None
        return parse_listing(text, self.ignore), unread_rows(text)

    def fetch(self, entry: dict, dest_dir: str) -> tuple[str, int]:
        """Download one entry. Returns (path, bytes). Writes via a .part temp then renames, so
        an interrupted run can never leave a truncated file that skip-if-present would later accept.

        Raises `ShortRead` when the body is smaller than the listing promised — WITHOUT renaming. The
        `.part` guard was already here and did not cover this case: `short_read` was consulted only
        AFTER `os.replace` had already promoted the truncated body to its final name, at which point
        skip-if-present saw a plausible file and never came back for it (CAPTURE-HOST-DEEP-AUDIT §C5).
        Leaving the `.part` behind means the destination stays absent, so the next run re-fetches."""
        # The same check as `pull_into`, because this method joins the name again for any caller.
        why = name_refusal(entry["name"])
        if why is not None:
            raise ValueError(why)
        dest = os.path.join(dest_dir, local_name(entry["name"]))
        os.makedirs(dest_dir, exist_ok=True)
        url = urllib.parse.urljoin(self.base + "/", entry["href"])

        # PROMOTE AN ALREADY-COMPLETE .part INSTEAD OF RE-FETCHING IT.
        # The ceil bug left 487 of these — 246 MB of byte-perfect files rejected against a rounded
        # display string and re-downloaded, and re-rejected, every run. With the completeness test
        # fixed they would all simply re-download; a HEAD is cheaper than the body and settles it.
        # Only ever promotes on an EXACT match against the declared length: this is the one place that
        # turns an unverified file into a trusted one, so it does not get to guess.
        tmp = dest + ".part"
        if os.path.exists(tmp) and not os.path.exists(dest):
            try:
                req = urllib.request.Request(url, method="HEAD")
                with urllib.request.urlopen(req, timeout=self.timeout) as r:
                    declared = int(r.headers.get("Content-Length") or 0)
                have = os.path.getsize(tmp)
                if declared > 0 and have == declared:
                    os.replace(tmp, dest)
                    return dest, have
            except Exception:  # noqa: BLE001 — a failed HEAD just means "download it"
                pass

        data, declared = self._get(url, want_length=True)
        with open(tmp, "wb") as fh:
            fh.write(data)
        if short_read(entry, len(data), declared):
            time.sleep(self.delay)
            raise ShortRead(
                f"{entry['name']}: declared {declared or entry.get('size', '?')}, "
                f"got {len(data)} bytes — left as {os.path.basename(tmp)}"
            )
        os.replace(tmp, dest)
        time.sleep(self.delay)
        return dest, len(data)


class _RouteUnread:
    """The answer of a route probe that failed. Its own type, so it is never an interface name and
    never the `None` of a box that has no default route."""

    def __repr__(self) -> str:
        return "<default route not read>"


ROUTE_UNREAD = _RouteUnread()


def default_route_dev() -> "str | None | _RouteUnread":
    """The interface currently carrying the default route, None when the box has no default route, or
    `ROUTE_UNREAD` when the probe failed. This is the box's lifeline: SSH, the served monitor, NTP and
    the NAS pull all ride it, and the ez Share card is a dead end with no route anywhere. Read it
    BEFORE associating and again after, and treat any change as a fault.

    A FAILED PROBE IS NOT "NO ROUTE". Both gave None before, and `wifi_up` reads None as "no guard",
    so a probe that timed out switched the guard off."""
    try:
        p = subprocess.run(["ip", "route", "show", "default"], capture_output=True, text=True, timeout=10)
    except Exception:  # noqa: BLE001 — never let a probe kill the task
        return ROUTE_UNREAD
    if p.returncode != 0:
        return ROUTE_UNREAD
    m = re.search(r"\bdev\s+(\S+)", p.stdout or "")
    return m.group(1) if m else None


# Exit codes this daemon's privileged helpers actually produce. `sudo` reserves 1 for its own refusal
# and passes the child's code through otherwise, so a bare number is ambiguous — the OUTPUT is what
# disambiguates, and every rule below requires it.
# NOTE THE `.*` BETWEEN THE THREAD NAME AND "panicked": the real line carries the pid —
# `thread 'main' (9270) panicked at src/system/audit.rs:80:14` — so a pattern that expects
# `'main' panicked` misses every actual occurrence. Written from the journal, not from memory of the
# format; the first version was tested against an invented string and matched nothing real.
_RUST_PANIC = re.compile(r"thread '[^']*'.*panicked at|note: run with `RUST_BACKTRACE")
_SUDO_REFUSED = re.compile(
    r"a (?:password|terminal) is required|not allowed to execute|"
    r"may not run|no tty present|incorrect password",
    re.I,
)
_NOT_FOUND = re.compile(
    r"command not found|no such file or directory: |not installed|"
    r"executable file not found",
    re.I,
)


def helper_failure_kind(rc: int, out: str) -> str:
    """Why a privileged helper failed, from its exit code AND its output. Pure.

    THE CASE THIS EXISTS FOR. On 2026-07-26 every helper on the live box failed with `rc=101` and
    `thread 'main' panicked at src/system/audit.rs:80:14` — sudo-rs CRASHING, not refusing. The daemon
    logged the number and nothing read it, so `cpap.state: "error"` sat unexplained for ten days and two
    correct-but-irrelevant code fixes were credited with covering it (FOLLOWUPS-II §1). A crash in the
    privilege layer is an operational fault of a different KIND from a missing sudoers rule: one means
    the box's sudo is broken and no amount of retrying helps, the other is a one-line config fix.

    Classification is by EVIDENCE, never by the number alone. `sudo` passes the child's exit code
    through, so 101 is only a crash when the output carries a panic; otherwise it is just a program's
    exit status and this says so rather than inventing a diagnosis."""
    text = str(out or "")
    if _RUST_PANIC.search(text):
        return "crashed"  # the privilege layer itself died — retrying cannot help
    if rc == 124:
        return "timeout"  # _sh's own marker, below
    if rc == 127 or _NOT_FOUND.search(text):
        return "missing"  # the target binary is not installed
    if _SUDO_REFUSED.search(text):
        return "refused"  # sudoers says no — a config fix, not a fault
    return "failed"  # a genuine non-zero from the tool, cause unclassified


def _sh(
    argv: list[str], timeout: float, sudo: bool = False, quiet: bool = False, stdin: str | None = None
) -> tuple[int, str]:
    """Run one command, bounded, never raising. `sudo -n` (non-interactive) because this runs from a
    daemon with nobody to answer a password prompt — a missing sudoers rule must fail fast and loudly,
    not hang until the run deadline.

    `quiet=True` logs an ordinary failure at DEBUG, for a caller that reads the return code and logs
    its own verdict. A CRASHED privilege layer still logs at ERROR."""
    cmd = ["sudo", "-n", *argv] if sudo else argv
    try:
        if sudo:
            p = proc_util.run_sudo(cmd, text=True, timeout=timeout, input=stdin)
        else:
            p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, input=stdin)
        out = ((p.stdout or "") + (p.stderr or "")).strip()
        if p.returncode:
            kind = helper_failure_kind(p.returncode, out)
            # CRASHED is the one worth raising the voice for: it means the privilege layer is broken, so
            # every other helper this cycle will fail too and the cause is not in this codebase.
            (log.error if kind == "crashed" else log.debug if quiet else log.warning)(
                "cpap: %s -> rc=%d [%s] %s", " ".join(cmd[:4]), p.returncode, kind, out[:160]
            )
        return p.returncode, out
    except FileNotFoundError:
        return 127, f"{cmd[0]}: not installed"
    except subprocess.TimeoutExpired:
        return 124, f"timed out after {timeout:.0f}s"
    except Exception as e:  # noqa: BLE001 — association is best-effort
        return 1, repr(e)


# ── association backends ────────────────────────────────────────────────────────────────────────────
# Two, chosen at runtime. NetworkManager is what a desktop has; a server appliance does not — vigil runs
# netplan/systemd-networkd with no `nmcli` at all, which the nmcli-only first cut discovered the hard way
# (it would have logged "nmcli not installed" nightly and shown a permanently red card).


def backend() -> str:
    """'nmcli' when NetworkManager is present, else 'wpa' (wpa_supplicant). Probed, never assumed."""
    import shutil

    return "nmcli" if shutil.which("nmcli") else "wpa"


# The card's AP is a dead end: it routes nowhere and serves no DNS worth having. So the wpa backend
# assigns a STATIC address and installs NO ROUTE OF ANY KIND. That is a stronger guarantee than the
# nmcli path's `ipv4.never-default` — there is no route to suppress, and no DHCP client to talk us into
# one. `ip addr add` alone creates only the on-link /24, which is exactly enough to reach 192.168.4.1.
WPA_IFACE, WPA_ADDR = "wlp1s0", "192.168.4.2/24"


# Where the box's network interfaces are enumerated. A module constant so the existence check below is
# reachable from a test without a real radio.
SYS_NET = "/sys/class/net"


def default_wifi_iface(_sys: str | None = None) -> str:
    """The box's first `wl*` interface, or `WPA_IFACE` if none can be read.

    `WPA_IFACE` was a module constant with NO config key while `backend()` returns `wpa` whenever
    `nmcli` is absent — which this module's own comment says is precisely the vigil box. On that branch
    `profile` is DEAD, yet the failure was reported as `Wi-Fi profile 'ezshare' would not come up
    safely`, naming the one setting that branch never reads, and `config.example.yaml` documents
    `wifi_profile` as the only Wi-Fi knob (CAPTURE-HOST-DEEP-AUDIT §E5):

        nmcli on PATH? None -> backend() = wpa ; WPA_IFACE = wlp1s0 ; host has wlp10s0
        LOG WARNING: cpap: sudo -n ip link -> rc=1 Cannot find device "wlp1s0"

    Not silent — `STATUS['cpap']` goes to `state='error'` with a detail and each failed command logs a
    warning — so this is a robustness defect, not a hidden one. What was wrong is that the surfaced
    REASON pointed at the wrong knob. A discovered default plus a real `cpap.wifi_iface` key fixes
    both halves."""
    try:
        names = sorted(n for n in os.listdir(_sys or SYS_NET) if n.startswith("wl"))
    except OSError:
        return WPA_IFACE
    return names[0] if names else WPA_IFACE


# The card's Wi-Fi needs root, and `tepna-cpap-wifi.sh` holds all of it: fixed verbs, a config that the
# helper writes itself, and a control folder that only root can write. This module held a sudo grant on
# `ip`, `wpa_supplicant` and `wpa_cli` before, and that grant was wider than this job needs.
#
# TWO SUPPLICANTS RUN ON THE BOX. The packaged `wpa_supplicant.service` keeps its sockets in
# `/run/wpa_supplicant`. A second one that uses that folder exits 255 at once, and a `wpa_cli` with no
# `-p` reaches the packaged one, so `terminate` would cut the Wi-Fi of the box (2026-07-27, measured).
# The helper pins each call to its own folder.
CARD_WIFI_HELPER = "tepna-cpap-wifi.sh"


def _card_wifi(
    verb: str, iface: str, *args: str, timeout: float, quiet: bool = False, stdin: str | None = None
) -> tuple[int, str]:
    """Run one verb of the card helper as root. rc 126 when no root-owned copy is installed: a sudo
    call on a copy that the service user can write is a root escalation, so it is never made."""
    path = helper_path.resolve(CARD_WIFI_HELPER)
    warn = helper_path.grant_warning(path)
    if warn:
        return 126, warn
    return _sh([path, verb, iface, *args], timeout, sudo=True, quiet=quiet, stdin=stdin)


def associated(iface: str, sysfs: str = "/sys/class/net") -> bool | None:
    """Is `iface` associated to an AP? Read from /sys, so it needs NO privilege and no helper binary.

    WHY NOT wpa_cli, WHICH IS RIGHT THERE. wpa_cli creates its own CLIENT socket under /tmp, and the
    capture unit runs ProtectSystem=strict — so every status poll fails with
    `Failed to connect to non-global ctrl_ifname: … Read-only file system` even when wpa_supplicant is
    up, associated, and its sockets exist. The harvest was therefore reporting "did not associate
    within 45s" for a radio that had associated in four seconds. Measured on the box 2026-07-28.

    `carrier` is the same fact without the socket:

        link down            carrier unreadable (EINVAL)   ← NOT associated
        up, not associated   carrier=0                     wpa_state=SCANNING
        associated           carrier=1                     wpa_state=COMPLETED

    Verified against the real radio and the real card, side by side with wpa_cli, before this replaced
    it. Returns None when the file cannot be read at all, so the caller can tell "not associated" from
    "this kernel/driver will not tell me" and fall back rather than guess."""
    # `sysfs` is a parameter so this is testable by pointing it at a directory, rather than by
    # monkeypatching builtins.open — which is both fragile and reaches far beyond the code under test.
    try:
        with open(os.path.join(sysfs, iface, "carrier")) as fh:
            return fh.read().strip() == "1"
    except OSError:
        # EINVAL is the normal answer for a DOWN link — that is a real "no", not an unknown.
        try:
            with open(os.path.join(sysfs, iface, "operstate")) as fh:
                if fh.read().strip() == "down":
                    return False
        except OSError:
            pass  # operstate was unreadable too, so we still do not know — and `None` below is
            # that answer. Never False: an unreadable link is not a DOWN link.
        return None


def supplicants_for(iface: str, cmdlines: dict[int, str]) -> list[int]:
    """PIDs from `cmdlines` that are OUR supplicant for `iface`. Pure, so the claim below is testable.

    `-i <iface>` is the discriminator, and it has to be, for two reasons measured on the live box:
      * the SYSTEM supplicant is always running there (`-u -s -O DIR=/run/wpa_supplicant`, D-Bus mode,
        no `-i`), so "is any wpa_supplicant alive?" answers yes forever and would warn on every cycle;
      * ours is started `wpa_supplicant -B -i <iface> -c <conf>`, so the interface is what separates
        the process we are responsible for from the one the OS owns.

    Matching is on the ARGUMENT, never on a substring of the whole line: an iface name is short enough
    ("wlan0") to appear inside an unrelated path, and this decides whether we shout about a leak."""
    out = []
    for pid, cmd in (cmdlines or {}).items():
        args = [a for a in str(cmd).split("\0") if a]
        if not args or os.path.basename(args[0]) != "wpa_supplicant":
            continue
        if any(a == "-i" and i + 1 < len(args) and args[i + 1] == iface for i, a in enumerate(args)):
            out.append(pid)
    return sorted(out)


def _live_supplicants(iface: str) -> list[int]:
    """`supplicants_for` against /proc. Read directly rather than via `pgrep -f`, which would match its
    OWN command line (CLAUDE.md §4) — the pattern would contain "wpa_supplicant" and the interface."""
    cmdlines = {}
    try:
        for name in os.listdir("/proc"):
            if not name.isdigit():
                continue
            try:
                with open(f"/proc/{name}/cmdline", "rb") as fh:
                    cmdlines[int(name)] = fh.read().decode("utf-8", "replace")
            except OSError:
                continue  # the process exited between listdir and open
    except OSError:
        return []  # no /proc (not Linux) — cannot verify, so claim nothing
    return supplicants_for(iface, cmdlines)


def _wpa_up(iface: str, ssid: str, psk: str, addr: str, timeout: float) -> bool:
    ok, why = wifi_join.validate_passphrase(ssid, psk)
    if not ok:
        log.error("cpap: the card's network name or key cannot be used — %s", why)
        return False
    # The name goes as hex and the key as the derived 64-hex PSK, on STDIN: /proc shows each argument of
    # each process to every local user, and hex cannot add a line to the config that the helper writes.
    secret = f"{ssid.encode().hex()}\n{wifi_join.derive_psk(ssid, psk)}\n"
    rc, out = _card_wifi("start", iface, timeout=30, stdin=secret)
    if rc == 126:
        log.error("cpap: the card's Wi-Fi was not started — %s", out)
        return False
    if rc:
        # A FAILED START IS NOT A FAILED ASSOCIATION. `wpa_supplicant -B` exits non-zero when one is
        # ALREADY running on this interface ("nl80211: deinit ifname=…"), and that one can associate for
        # us. So log it and go on to the poll. The poll is bounded, so a real failure costs `timeout`.
        log.warning(
            "cpap: the supplicant start returned rc=%s on %s (%s) — continuing; an existing "
            "supplicant may still associate",
            rc,
            iface,
            _last_line(out),
        )
    deadline = time.monotonic() + max(5.0, timeout)
    while time.monotonic() < deadline:  # bounded wait for association
        # PRIMARY: /sys carrier — no privilege and no socket.
        # FALLBACK: the helper's status, for a driver that will not expose carrier. Only consulted when
        # the primary says "I cannot tell" (None), never to override a definite answer.
        up = associated(iface)
        if up is None:
            rc, out = _card_wifi("status", iface, timeout=8)
            up = rc == 0 and "wpa_state=COMPLETED" in out
        if up:
            rc, out = _card_wifi("addr", iface, addr, timeout=10)  # NO route, ever
            # AN ADDRESS THAT IS ALREADY THERE IS NOT A REFUSAL. An inherited supplicant (see above) can come
            # with the address of the run before it, and `ip` prints one of two texts, by the kernel version.
            if rc and not any(t in out for t in ("File exists", "already assigned")):
                log.error("cpap: the card's Wi-Fi is up, but %s got no address (rc=%s, %s)", iface, rc, _last_line(out))
                _wpa_down(iface)
                return False
            return True
        time.sleep(1.0)
    log.warning("cpap: wpa_supplicant did not associate to %r within %.0fs", ssid, timeout)
    _wpa_down(iface)
    return False


def _last_line(out: str) -> str:
    return out.strip().splitlines()[-1] if out.strip() else "no output"


def _wpa_down(iface: str) -> bool:
    """Leave the card: the helper flushes the address, ends OUR supplicant and takes the link down.
    Best-effort — a box that cannot tear down cleanly must still not raise into the harvest task."""
    # QUIET, BECAUSE THE VERDICT IS BELOW. Measured on the capture box 2026-11-07: each daemon start
    # logged the terminate's rc=255 at WARNING, and the next line said at INFO that no supplicant was
    # bound, so there was nothing to terminate.
    rc, out = _card_wifi("stop", iface, timeout=30, quiet=True)
    # DO NOT SWALLOW IT. This used to `return True` unconditionally, so a terminate that never worked
    # reported a clean teardown over a leaked root process (measured 2026-07-29).
    if rc:
        # VERIFY THE CLAIM BEFORE MAKING IT. rc=255 is also the normal answer when no supplicant of ours
        # is up, and that warned twice per cycle about a process that was not there (2026-08-05). So ASK
        # the process table: a real leak still has a process bound to `-i <iface>`, and still warns.
        leaked = _live_supplicants(iface)
        detail = _last_line(out)
        if leaked:
            log.warning(
                "cpap: the teardown failed on %s (rc=%s, %s) — supplicant STILL RUNNING as pid(s) %s",
                iface,
                rc,
                detail,
                ", ".join(str(p) for p in leaked),
            )
        elif rc == 255:
            log.info(
                "cpap: wpa_cli terminate returned rc=%s on %s (%s) — no supplicant is bound to it, "
                "so there was nothing to terminate",
                rc,
                iface,
                detail,
            )
        else:
            # Refused, not installed, timed out, or the link stayed up: the card may still be joined.
            log.warning("cpap: the teardown of %s did not finish (rc=%s, %s)", iface, rc, detail)
    return rc == 0


def harden_profile(profile: str) -> bool:
    """nmcli backend only. Force the safety settings on every run rather than trusting whoever created
    the profile; the failure it prevents is losing the box.

      ipv4.never-default yes    the card must NEVER become the default gateway — it routes nowhere
      ipv4.ignore-auto-dns yes  a default route is not the only way to break the box: NM would install
                                the card's DHCP resolvers system-wide and name resolution dies
      ipv6.method disabled      no v6 default from the card either
      autoconnect no            it may only ever come up because this poller asked

    The wpa backend needs none of this — it installs no route and runs no DHCP client, so returns True.
    """
    if backend() != "nmcli":
        return True
    return _nmcli(
        [
            "connection",
            "modify",
            profile,
            "ipv4.never-default",
            "yes",
            "ipv4.ignore-auto-dns",
            "yes",
            "ipv6.method",
            "disabled",
            "connection.autoconnect",
            "no",
        ],
        20.0,
    )


def wifi_up(
    profile: str,
    timeout: float = 45.0,
    guard_dev: "str | None | _RouteUnread" = None,
    ssid: str = "ez Share",
    psk: str = "88888888",
    iface: str | None = None,
    addr: str = WPA_ADDR,
    root: str | None = None,
) -> bool:
    """Associate to the card, then PROVE the box's lifeline survived it.

    `guard_dev` is the default-route interface observed before associating. If the default route moves
    (or disappears), the association is torn down and this returns False — we would rather skip a day of
    CPAP files than strand the box on a network with no route out. The guard runs for BOTH backends:
    the wpa path cannot install a route by construction, but verifying beats reasoning about it.

    `ROUTE_UNREAD` refuses before any association: a lifeline that was not read cannot be proved to
    have survived. `None` is a box with no default route, and the route is read after the association
    all the same: the card interface must not hold it, and that read must succeed.

    A `guard_dev` that IS the card interface refuses before any association also. The box uses that
    interface as its uplink, so the comparison after the join would compare it with itself and pass,
    and the teardown would then take the only link of the box down (CW1, Tern #27060).

    `iface` defaults to the box's first `wl*` rather than a literal (§E5); pass `cpap.wifi_iface` to
    override. It FAILS FAST with a reason naming the interface, because the previous behaviour was to
    fail deep inside `ip link` and be reported as a `wifi_profile` problem — a setting the wpa branch
    never reads."""
    iface = iface or default_wifi_iface()
    if guard_dev is ROUTE_UNREAD:
        log.error("cpap: the default route could not be read before associating — not associating")
        return False
    if guard_dev == iface:
        log.error("cpap: this box uses the card interface %r as its uplink — not associating", iface)
        return False
    if backend() == "nmcli":
        harden_profile(profile)
        if not _nmcli(["connection", "up", profile], timeout):
            return False
    else:
        if not os.path.isdir(os.path.join(SYS_NET, iface)):
            log.error(
                "cpap: Wi-Fi interface %r does not exist on this box (wpa backend, so "
                "`wifi_profile` is not consulted) — set `cpap.wifi_iface`",
                iface,
            )
            return False
        if not _wpa_up(iface, ssid, psk, addr, timeout):
            return False
    now = default_route_dev()
    # With no default route before, only two answers are a fault: the card interface holds the
    # default route, or the route could not be read.
    moved = (now is ROUTE_UNREAD or now == iface) if guard_dev is None else now != guard_dev
    if moved:
        log.error(
            "cpap: default route moved %r -> %r after associating — tearing down, the card must "
            "never carry the default route",
            guard_dev,
            now,
        )
        # `root` goes to the teardown also. Without it the teardown reads a different control
        # directory from the one `_wpa_up` used, and its `terminate` reaches no supplicant.
        wifi_down(profile, iface=iface, root=root)
        return False
    return True


def wifi_down(profile: str, timeout: float = 30.0, iface: str | None = None, root: str | None = None) -> bool:
    """Drop the association. Safe to call when already down — the poller calls this on the way in as
    well as the way out, so a run killed mid-transfer cannot leave the card associated indefinitely."""
    if backend() == "nmcli":
        return _nmcli(["connection", "down", profile], timeout)
    return _wpa_down(iface or default_wifi_iface())


def wifi_release(profile: str, timeout: float = 30.0, iface: str | None = None, root: str | None = None) -> bool:
    """The teardown at the start and at the end of the CPAP task: `wifi_down`, but never on the uplink.

    Those two calls do not know who made the association. An interface that holds the default route is
    the link of the box and not a card that a killed run left, so it stays as it is. So does an
    interface whose role could not be read (CW3, Tern #27060). True when the teardown ran and passed.

    This check is NOT in `wifi_down`: the guard in `wifi_up` must take down a card that took the route."""
    iface = iface or default_wifi_iface()
    route = default_route_dev()
    if route is ROUTE_UNREAD:
        log.warning("cpap: the default route could not be read — leaving %r as it is", iface)
        return False
    if route == iface:
        log.info("cpap: this box uses %r as its uplink — leaving it as it is", iface)
        return False
    return wifi_down(profile, timeout, iface, root)


def _nmcli(args: list[str], timeout: float) -> bool:
    rc, _out = _sh(["nmcli", *args], timeout)
    return rc == 0


def escapes_root(box_root: str, dest: str) -> bool:
    """True when `dest` lands outside `box_root`: an absolute `dest_subdir`, or one that climbs out.

    The harvest destination is `os.path.join(root, dest_subdir)`, and `os.path.join` returns an
    absolute second argument verbatim. A destination off the box root is the mounted-share case, and
    there an unmounted mountpoint is a present, empty, writable directory on the boot disk.
    `storage_targets.py` owns that distinction, and the archive card in `capture.py` states it too.

    PURE, and both paths come from the caller: only the caller knows the box root. Symlinks resolve
    first, so a `captures/cpap` that points at a share reads as an escape, which it is."""
    root = os.path.realpath(box_root)
    target = os.path.realpath(dest)
    if root == target:
        return False
    return not target.startswith(root.rstrip("/") + "/")


def dest_refusal(dest_root: str, require_mount: bool) -> str | None:
    """The sentence that refuses the walk before it writes, or None when the walk may write.

    `os.path.ismount`, NEVER `os.path.isdir`: an unmounted mountpoint is a present, empty, writable
    directory, so `makedirs(..., exist_ok=True)` in `fetch` creates the whole tree on the boot disk
    and the walk reports a normal harvest (row
    `2026-12-02-cpap-harvest-creates-an-unmounted-destination`). The two refusals read differently on
    purpose: an operator fixes an absent mountpoint and an idle mount unit by different means."""
    if not require_mount:
        return None
    if os.path.ismount(dest_root):
        return None
    if os.path.isdir(dest_root):
        return f"{dest_root} exists and nothing is mounted on it, so a harvest would fill the boot disk"
    return f"{dest_root} is absent, so nothing is mounted on it"


def harvest(
    dest_root: str,
    base: str = DEFAULT_BASE,
    nights: set[str] | None = None,
    deadline: float | None = None,
    ignore=DEFAULT_IGNORE,
    timeout: float = 20.0,
    retries: int = 5,
    require_mount: bool = False,
) -> dict:
    """Mirror the card into `dest_root`, preserving the native ResMed layout verbatim (card-root files,
    SETTINGS/, DATALOG/<YYYYMMDD>/). §7's integration contract requires the vendor layout so files route
    with NO new parser branch, and the harvester must not rename, flatten or re-stamp anything — the EDF
    header carries its own start datetime and is the only clock authority (`CLAUDE.md` §🔒).

    `deadline` is a monotonic wall-clock cap; when it passes the run stops CLEANLY and reports partial.
    A truncated run is fine — skip-if-present resumes tomorrow. A run that never returns is not.
    """
    ez = EzShare(base, timeout=timeout, retries=retries, ignore=ignore)
    # `nights` is a COUNT and stays one — it is published into STATUS and rendered by the monitor, and
    # `test_webmon_state_contract` pins the shape of what the state endpoint serves. `night_keys` is the
    # same fact as a LIST, added as a SIBLING rather than by widening `nights`, for exactly the reason
    # `cpap_live` is a sibling of `cpap`: a consumer reading the old key must keep getting the old type.
    # The walk already knows these names (it creates one DATALOG directory per night), so this surfaces
    # information already in hand rather than adding a second traversal — which is what the CPAP
    # inventory oracle would otherwise have to do for itself.
    # `dict[str, Any]`, not a union: this is a STATUS BLOB that goes out as JSON, and its values are
    # genuinely of different kinds — counters, lists, a flag. Inference joins them to `object`, which
    # then rejects `st["nights"] += 1` and `st["night_keys"].append(...)` — the two ways it is used.
    st: dict[str, Any] = {
        "files": 0,
        "bytes": 0,
        "skipped": 0,
        "nights": 0,
        "night_keys": [],
        "short": [],
        "errors": [],
        "partial": False,
        # F3 (Tern batch 42): None until a DATALOG listing is read. 0 is an EMPTY DATALOG; a card with
        # no DATALOG, or a walk that never reached it, counted no nights and says so.
        "nights_on_card": None,
        # The nights of the request that the card does not hold, as a sorted list. None when the
        # request named no night, or when no DATALOG listing was read.
        "nights_absent": None,
        "reaped": 0,
        # F2: what answered at the card root. "listing", or "not-a-listing" for a 200 page that is no
        # directory listing. Before this key, that page read as an empty card.
        "answered": None,
        # The sentence that refused the walk, or None when the walk ran. A refusal is NOT an error
        # the operator retries: the destination has to be mounted first, so it reads as its own key.
        "refused": None,
    }

    # THE DESTINATION GUARD RUNS BEFORE ANY WRITE. `fetch` creates its directory tree with
    # `makedirs(..., exist_ok=True)`, so a walk over an unmounted mountpoint would fill the boot disk
    # and report a normal harvest. `answered` stays None here: the card was never consulted.
    refused = dest_refusal(dest_root, require_mount)
    if refused:
        st["refused"] = refused
        # ALSO an error, so that both readings of a blob already call this a failure: `outcome` answers
        # `error` for the manual pull, and the nightly loop's `bad` keeps the job owed. The named
        # sentence lives in `refused`, which separates "we refused to write" from "a fetch failed".
        st["errors"].append("dest: " + refused)
        return st

    def expired() -> bool:
        if deadline is not None and time.monotonic() > deadline:
            st["partial"] = True
            return True
        return False

    def pull_into(entries, subdir):
        for e in entries:
            if expired():
                return
            if e["isdir"]:
                continue
            # BEFORE `should_fetch`, which already reads the joined path: no bad name reaches the disk.
            why = name_refusal(e["name"])
            if why is None and href_leaves(base, e["href"]):
                why = f"{e['name']!r}: refused, its address leaves the card"
            if why is not None:
                st["errors"].append(why)
                continue
            dest = os.path.join(subdir, local_name(e["name"]))
            if not should_fetch(e, dest):
                st["skipped"] += 1
                reap_stale_part(dest, st)
                continue
            try:
                _p, n = ez.fetch(e, subdir)
            except ShortRead as ex:
                # A truncated body is NOT a fetched file: it is left as a `.part`, so the destination
                # stays absent and the next run re-fetches it. Reported under `short` (the diagnostic
                # this list has always been for) rather than only as a transport error.
                st["short"].append(str(ex))
                continue
            except Exception as ex:  # noqa: BLE001 — one bad file must not end the run
                st["errors"].append(f"{e['name']}: {ex}")
                continue
            st["files"] += 1
            st["bytes"] += n

    def ls(href: str, where: str) -> "list[dict] | None":
        # A page that is no listing is an error, so the job stays owed. It is never an empty directory.
        if href_leaves(base, href):
            st["errors"].append(f"{where}: refused, the address of the listing leaves the card")
            return None
        try:
            rows, unread = ez.listing_checked(href)
        except Exception as ex:  # noqa: BLE001 — one listing must not end the run
            # F1. A card that gives no ROOT listing did not answer: that error leaves the walk as it
            # did, and the caller alerts. A LATER listing that fails is one directory lost. Before
            # this arm it ended the walk, and the counts of the files already fetched went with it.
            if where == CARD_ROOT:
                raise
            st["errors"].append(f"{where}: {ex}")
            return None
        if rows is None:
            st["errors"].append(f"{where}: the card answered with a page that is not a directory listing")
        elif unread:
            # F2. The rows that were read are still walked; the job stays owed for the others.
            st["errors"].append(f"{where}: the footer counts {unread} more entries than the rows that were read")
        return rows

    root = ls("dir?dir=A:", CARD_ROOT)
    if root is None:
        st["answered"] = "not-a-listing"
        return st
    st["answered"] = "listing"
    pull_into(root, dest_root)  # STR.edf, Identification.*

    for e in root:  # SETTINGS/
        if e["isdir"] and e["name"].upper() == "SETTINGS" and not expired():
            pull_into(ls(e["href"], e["name"]) or [], os.path.join(dest_root, e["name"]))

    for e in root:  # DATALOG/<night>/
        if not (e["isdir"] and e["name"].upper() == "DATALOG") or expired():
            continue
        listed = ls(e["href"], e["name"])
        if listed is None:
            continue
        found = [n for n in listed if is_night_dir(n)]
        st["nights_on_card"] = len(found)
        if nights is not None:
            st["nights_absent"] = sorted(nights - {n["name"] for n in found})
        # F5: `nights=set()` asks for no night. Only None means every night.
        todo = sorted((n for n in found if nights is None or n["name"] in nights), key=lambda x: x["name"])
        for n in todo:
            if expired():
                break
            held = st["files"] + st["skipped"]
            pull_into(ls(n["href"], n["name"]) or [], os.path.join(dest_root, "DATALOG", n["name"]))
            # F4: a night counts only when its walk wrote a file or found one present. An empty night
            # directory, or one whose every fetch failed, is no harvested night.
            if st["files"] + st["skipped"] > held:
                st["nights"] += 1
                st["night_keys"].append(n["name"])
    return st
