# tepna-capture — alerts.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# PUSH ALERTING. The monitor page is a PULL surface — you only see a problem if you go look. For a bedside
# box a lost night is unrecoverable, so the two events worth a phone buzz are:
#
#   • a configured sensor going OFFLINE and staying offline (dead battery, wandered out of range) — catch
#     it while you are still awake, not at breakfast;
#   • the daemon (re)STARTING — a spurious overnight restart is otherwise invisible.
#
# Transport is a generic webhook POST (ntfy.sh, a Discord/Slack/Telegram bridge, Home Assistant, …), so no
# vendor is baked in. DISABLED by default and only ever fires to a URL the operator put in config.yaml —
# this module never invents a destination. Alerting must NEVER take capture down, so every failure here is
# swallowed; the worst case is a missed notification, never a missed night.
from __future__ import annotations
import datetime as _datetime
import logging
import math as _math
from collections.abc import Iterable
import time as _time
import unicodedata as _unicodedata
from urllib.parse import unquote, urlsplit, urlunsplit

import polar_pmd as pmd

_log = logging.getLogger("tepna-capture")


class AlertsError(ValueError):
    """A rejected webhook URL. Mirrors storage_targets.StorageError so webmon can 400 uniformly."""


# ── THE WEBHOOK URL IS A CREDENTIAL, AND IS TREATED AS ONE ────────────────────────────────────────
# For every transport this targets — ntfy, Discord, Slack, Telegram, Home Assistant — possession of the
# URL *is* the authorisation to post. It is a bearer token shaped like a link. So it follows the same
# rule storage_targets states for passwords: the operator may SET it from the monitor, and the monitor
# will never hand it back. The API returns whether one is configured plus a scheme+host HINT with the
# path (i.e. the token) stripped — enough to answer "which endpoint is this pointed at?" without putting
# the credential on a LAN-reachable page.
#
# This is also why the key is NOT in settings_schema.SETTINGS: `/api/settings` echoes every value it
# owns straight back to the UI, which for this one would publish the secret to anyone who can reach the
# box. A dedicated write-only endpoint is the whole reason this lives here instead.
_MAX_URL = 2048


def validate_webhook_url(value) -> str:
    """Coerce + validate a webhook URL. Returns "" for an explicit clear, else a vetted absolute URL."""
    if value is None:
        return ""
    if not isinstance(value, str):
        raise AlertsError("webhook_url must be a string")
    v = value.strip()
    if not v:
        return ""  # explicit clear — the one way to switch alerting off
    if len(v) > _MAX_URL:
        raise AlertsError(f"webhook_url is too long (max {_MAX_URL})")
    # Control characters are a header/log-injection vector once this reaches aiohttp and the journal.
    if any(ord(c) < 0x20 or ord(c) == 0x7F for c in v):
        raise AlertsError("webhook_url contains control characters")
    try:
        parts = urlsplit(v)
    except ValueError as e:  # malformed IPv6 literal, bad port, …
        raise AlertsError(f"webhook_url is not a valid URL: {e}") from None
    if parts.scheme not in ("http", "https"):
        # An allowlist, not a denylist: `file://` would make the box read a local file, and there is no
        # reason to POST an alert anywhere but HTTP(S).
        raise AlertsError("webhook_url must start with http:// or https://")
    if not parts.hostname:
        raise AlertsError("webhook_url has no host")
    return v


# ── THE ALERT EMAIL ADDRESS ────────────────────────────────────────────────────────────────────────
# ntfy sends an email itself when a publish carries an `Email:` header, so the box needs no mail server
# and no mail credentials. Other webhook services ignore the header. The address is personal data, so it
# follows the webhook URL's rule: the monitor may set it and never shows it back, and it stays out of the
# repo (it lives in the box's config.yaml only).
#
# SEVERAL ADDRESSES, ONE PUSH. ntfy takes one address per publish, and every publish to a topic also
# pushes to that topic's phones. So the first address rides on the push, and each further address goes
# to a second topic, `<topic>-mail`, that no phone subscribes to: one push, one email per address
# (owner ruling 2026-10-25). The extra publishes go out only after the push was delivered, because an
# undelivered push is sent again on the next poll and would email the extra addresses twice.
_MAX_EMAIL = 254  # RFC 5321's path limit
MAX_EMAILS = 5


def validate_email(value) -> str:
    """Coerce + validate one alert email address. Returns "" for an explicit clear.

    A shape check, not a deliverability check: one `@`, a dotted domain, no whitespace, no separators
    and no control characters. The value becomes an HTTP header, so anything that could end the header
    or name a second recipient is refused. The error never quotes the value."""
    if value is None:
        return ""
    if not isinstance(value, str):
        raise AlertsError("email must be a string")
    v = value.strip()
    if not v:
        return ""
    if len(v) > _MAX_EMAIL:
        raise AlertsError(f"email is too long (max {_MAX_EMAIL})")
    # EACH SPACE, CONTROL AND FORMAT CHARACTER OF UNICODE, not only the ASCII ones. U+00A0, U+0085, U+2028
    # and U+202E passed the old ASCII rule. Categories Z (separators) and C (control, format and the code
    # points with no character) have no place in an address that becomes an HTTP header.
    if any(c in ',;<>"' or _unicodedata.category(c)[0] in ("Z", "C") for c in v):
        raise AlertsError("email contains a space, a separator or a control character")
    local, at, domain = v.rpartition("@")
    if not at or not local or "@" in local or "." not in domain.strip(".") or domain != domain.strip("."):
        raise AlertsError("email is not one address of the form name@example.org")
    return v


def configured_emails(value) -> list[str]:
    """The stored addresses the daemon starts with, in order, without repeats, at most `MAX_EMAILS`.
    A hand-edited bad entry is logged and dropped: the daemon runs without it rather than refusing to
    start. The log line never quotes the value."""
    if value is None:
        return []
    if not isinstance(value, list):
        _log.warning("alerts.emails ignored: not a list")
        return []
    out: list[str] = []
    for item in value:
        try:
            v = validate_email(item)
        except AlertsError as e:
            _log.warning("alerts.emails entry ignored: %s", e)
            continue
        if v and v not in out:
            out.append(v)
    if len(out) > MAX_EMAILS:
        _log.warning("alerts.emails holds %d addresses; the first %d are used", len(out), MAX_EMAILS)
    return out[:MAX_EMAILS]


def email_hint(addr: str | None) -> str:
    """A label for a stored address: its first character and its domain. The first character lets
    the operator tell two addresses on one domain apart without the monitor showing either."""
    if not addr or "@" not in addr:
        return ""
    return addr[0] + "…@" + addr.rpartition("@")[2]


def mail_topic_url(url: str) -> str:
    """The email-only ntfy topic beside `url`: the same server, the path plus `-mail`."""
    p = urlsplit(url)
    return urlunsplit((p.scheme, p.netloc, p.path.rstrip("/") + "-mail", p.query, p.fragment))


def is_ntfy_topic(url: str) -> bool:
    """Is `url` an ntfy topic URL, by the rule `ntfy_publish` uses: exactly one path segment? A URL that
    does not parse is not one."""
    try:
        seg = urlsplit(url).path.strip("/")
    except ValueError:
        return False
    return bool(seg) and "/" not in seg


def ntfy_publish(url: str, payload: dict) -> tuple[str, dict]:
    """Where to POST `payload`, and in what shape, so an ntfy topic shows it as text and not as JSON.

    ntfy reads a JSON body as a structured message ONLY when it is posted to the server ROOT with a
    `topic` field. Posted to the topic URL itself, the same body is the message text, so every phone and
    every email copy showed the raw `{"title": …, "message": …}` (measured 2026-11-01: 29 of 31 vigil
    alerts arrived with no title). An ntfy topic URL is exactly one path segment (`/<topic>`), so that
    shape is published to the root with `topic` added and the query kept (ntfy's `?auth=` rides there).
    The field holds the topic itself, so the percent codes of the path are decoded.

    Every other shape posts unchanged: a Discord, Slack or Home Assistant webhook has a deeper path (the
    path is where those services put the token), and a bare host has no topic to name."""
    p = urlsplit(url)
    seg = p.path.strip("/")
    if not seg or "/" in seg:
        return url, payload
    return urlunsplit((p.scheme, p.netloc, "/", p.query, "")), {**payload, "topic": unquote(seg)}


def webhook_hint(url: str | None) -> str:
    """A safe, non-secret label for a configured URL: scheme://host[:port]. THE PATH, THE QUERY AND THE
    USERINFO ARE REMOVED. A port that does not read gives no hint.

    The path is exactly where these services put the token (`/hooks/T00/B00/xxxx`,
    `/api/webhooks/<id>/<token>`), so returning it would defeat the point of not returning the URL.
    """
    if not url:
        return ""
    try:
        p = urlsplit(url)
        host, port = p.hostname, p.port
    except ValueError:  # never produced by a validated value, but a STORED one can predate
        return ""  # this validation — degrade to no hint rather than raise
    if not p.scheme or not host:
        return ""
    # THE HOST AND THE PORT, NEVER `netloc`. `netloc` also holds the userinfo, and a URL of the form
    # `https://user:password@host/topic` passes `validate_webhook_url`, so the old hint showed the
    # password on the monitor. An IPv6 host gets its brackets back.
    if ":" in host:
        host = f"[{host}]"
    return f"{p.scheme}://{host}" + ("" if port is None else f":{port}")


async def _http_post(url: str, payload: dict, headers: dict | None = None) -> bool:
    """POST `payload` as JSON with a short timeout. Returns True on a 2xx. aiohttp is already a daemon dep
    (webmon), imported lazily so `import alerts` stays cheap and dependency-free for tests."""
    import aiohttp

    timeout = aiohttp.ClientTimeout(total=10)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        async with session.post(url, json=payload, headers=headers) as resp:
            return 200 <= resp.status < 300


# ── TIERS: PAGE vs BOARD, SPLIT AT THE SOURCE (Kestrel ruling #2614 on consult #2612) ─────────────
# Measured before the split: 229 pushes in 7 days against an owner budget of at most 3 notices a
# day. The poller was already edge-triggered, so the volume was edge COUNT across devices, not flap
# spam — tiering decides which edges reach the phone; it does not de-flap. PAGE goes to the phone
# topic, BOARD to a second topic only the fleet bridge reads, and the split is here at the source
# because the phone has no filter (ruling (c)).
TIER_PAGE = "page"
TIER_BOARD = "board"
# An alert that did not arrive told nobody, so its repeat window does not run. The next try waits this
# long instead, because a caller repeats at each poll and a dead webhook holds each try to its timeout.
FAILED_ALERT_RETRY_SEC = 300.0

OFFLINE_PAGE_SEC = 1800  # the 30-minute bar: one sensor absent this long may page
PAGE_CLUSTER_DEVICES = 3  # …or this many configured devices absent inside the cluster window
PAGE_CLUSTER_WINDOW_SEC = 900  # the 15-minute cluster window
PAGE_CAP_PER_DAY = 3  # hard cap on counted pages per day; daemon-down and low-disk are exempt


def page_cap(value) -> int:
    """The configured `alerts.page_cap_per_day`. An absent key gives the default. A value that is not a
    whole number of 0 or more gives the default too, with one WARNING: `int(value)` at the daemon start
    once raised on it, and a daemon that does not start records no night. A text of 1 to 9 digits is
    read as its number, because `int(value)` read it and a box can have the value in quotes."""
    if value is None:
        return PAGE_CAP_PER_DAY
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value
    if isinstance(value, str):
        text = value.strip()
        if text.isascii() and text.isdigit() and len(text) <= 9:
            return int(text)
    _log.warning(
        "alerts.page_cap_per_day is %.80r, not a whole number of 0 or more; the default %d is used",
        value,
        PAGE_CAP_PER_DAY,
    )
    return PAGE_CAP_PER_DAY


_UNSET = object()  # configure() sentinel: "leave the board destination as it is"


def _route_name(tier: str, stand_in: bool) -> str:
    """Name the destination an alert REACHED, for the log line beside the counter.

    A delivery line that says only "delivered" cannot be told from a board delivery afterwards,
    and on a box with no `board_webhook_url` every BOARD edge reaches the phone. The journal is
    the record of last resort, so it has to carry the destination, not the intent."""
    if tier != TIER_BOARD:
        return "the phone"
    if stand_in:
        return "the phone topic, standing in for the board"
    return "the board"


def streamed_this_night(first_sample: float | None, night_began: float | None) -> bool:
    """PURE: did this device stream earlier this night — the one definition the cluster arm
    and the tier share (Kestrel ruling #4340 on #4559). `first_sample` is the start of the
    device's current recording episode (`stream_since` in the poller); `night_began` is the
    start of the latest night. A device with no sample this night is "not started", not
    "absent": it earns no page and no BOARD line from the cluster arm."""
    return first_sample is not None and (night_began is None or first_sample >= night_began)


def absence_tier(
    down_sec: float,
    *,
    in_window: bool,
    streamed: bool,
    cluster_size: int,
    page_sec: float = OFFLINE_PAGE_SEC,
    cluster_devices: int = PAGE_CLUSTER_DEVICES,
) -> str:
    """PURE: which tier an absence episode has earned. PAGE needs the capture window AND a device
    that streamed in that window (amendment 1 — a Verity on its charger at noon is no page), plus
    one of the two bars: the duration bar, or the cluster bar. Anything else is BOARD: the edge is
    recorded where the fleet works, it just does not buzz the phone."""
    if not (in_window and streamed):
        return TIER_BOARD
    if down_sec >= page_sec or cluster_size >= cluster_devices:
        return TIER_PAGE
    return TIER_BOARD


def classify_absence(
    down_sec: float,
    *,
    in_window: bool,
    streamed: bool,
    cluster_size: int,
    page_sec: float = OFFLINE_PAGE_SEC,
    cluster_devices: int = PAGE_CLUSTER_DEVICES,
) -> tuple[str, bool]:
    """`absence_tier` with the ruling's failure direction (amendment 3), plus the fact the caller
    needs: `(tier, undecided)`. `undecided` is True only when the classifier threw.

    🔴 THE SECOND MEMBER IS THE POINT. A thrown classifier answers PAGE so the alert is not
    hidden, but the tier it answers is a FALLBACK, not a measurement — nothing decided that this
    absence earned a page (§∅). A caller that cannot tell the two apart spends the daily page cap
    on it, and at the cap `send` answers True with a WARNING line and no page, so the caller
    latches the episode as paged and the one alert the ruling protects never buzzes. Row
    `2026-11-08-the-page-cap-overrides-the-classifier-failure-direction`.

    So an undecided tier travels as a FACT, and the caller sends it `cap_exempt`, beside
    daemon-down and low disk. The cap is a budget over alerts whose tier the classifier DECIDED.
    """
    try:
        return (
            absence_tier(
                down_sec,
                in_window=in_window,
                streamed=streamed,
                cluster_size=cluster_size,
                page_sec=page_sec,
                cluster_devices=cluster_devices,
            ),
            False,
        )
    except Exception as e:
        _log.warning("alert tier classification failed (%r) — treating the alert as PAGE", e)
        return TIER_PAGE, True


def is_clustered(starts: list[float], index: int, window_sec: float, n: int, started: list[bool] | None = None) -> bool:
    """PURE: does starts[index] belong to a cluster — some window of `window_sec`, anchored at a
    member's own start, holding at least `n` episode starts including this one? Anchoring at member
    starts is what keeps a spread trio (0 s, 800 s, 1600 s at a 900 s window) from counting: no
    single 15-minute window holds all three, so none of them pages on the cluster bar.

    `started` (Kestrel ruling #4340) is a parallel list: True where that episode's device
    streamed earlier the same night and then stopped. A device that has not yet streamed is
    "not started", not "absent": it neither joins nor anchors a cluster, so a startup trio —
    devices connecting one by one over several minutes — never pages on the cluster bar.
    None keeps the old all-count behaviour."""
    s = starts[index]
    if started is not None and not started[index]:
        return False
    for j, a in enumerate(starts):
        if started is not None and not started[j]:
            continue
        if (
            a <= s <= a + window_sec
            and sum(1 for k, b in enumerate(starts) if (started is None or started[k]) and a <= b <= a + window_sec)
            >= n
        ):
            return True
    return False


class BoardStreak:
    """Per-device consecutive-day streaks of BOARD-tier absence days. When the run containing a
    noted day reaches `days`, note() returns True exactly once for that run — the poller turns it
    into one TICKET board message (consult item 3).

    🔴 STATE IS IN MEMORY, SO A RESTART FORGETS THE STREAK — and a run reaching back to the earliest
    day this process saw is therefore a FLOOR, not a length (§∅). Two board days, a restart, then one
    more day reads as a run of 1 and fires nothing. note() cannot honestly fire on a run it never
    saw, so it says so instead: one WARNING names the floor the first time a short run reaches that
    earliest day. Row `2026-11-08-a-restart-resets-the-page-count-and-board-streak-silently`."""

    def __init__(self, days: int = 3):
        self.days = days
        self._seen: dict[str, set[_datetime.date]] = {}
        self._fired: set[tuple[str, _datetime.date]] = set()
        self._floor_logged: set[tuple[str, _datetime.date]] = set()

    def note(self, device: str, day: _datetime.date) -> bool:
        seen = self._seen.setdefault(device, set())
        seen.add(day)
        start = day
        while start - _datetime.timedelta(days=1) in seen:
            start -= _datetime.timedelta(days=1)
        end = day
        while end + _datetime.timedelta(days=1) in seen:
            end += _datetime.timedelta(days=1)
        run = (end - start).days + 1
        if run >= self.days and (device, start) not in self._fired:
            self._fired.add((device, start))
            return True
        if run < self.days and start == min(seen) and (device, start) not in self._floor_logged:
            # The run reaches the earliest day this process ever noted for this device, so the days
            # before it are unknown — the ticket may already be owed and nothing here can prove it.
            self._floor_logged.add((device, start))
            _log.warning(
                "board streak for %s runs %d day(s) from %s, the earliest day this process saw — "
                "earlier days are unknown, so the run is a floor and the %d-day ticket may be owed",
                device,
                run,
                start.isoformat(),
                self.days,
            )
        return False


class Notifier:
    """Edge-triggered webhook notifier. `send()` is a no-op unless both enabled and a URL are present;
    `key`+`dedupe_sec` suppress a repeat of the SAME alert within a window so one flapping sensor cannot
    spam the operator. `_post` is injectable for tests (defaults to the real webhook)."""

    def __init__(
        self,
        url: str | None = None,
        enabled: bool = False,
        _post=None,
        emails: list[str] | None = None,
        context: str = "",
        board_url: str | None = None,
        page_cap_per_day: int = PAGE_CAP_PER_DAY,
        _today=None,
    ):
        self.url = url
        # TIERING (#2614): `url` is the PAGE destination (the phone topic); `board_url` is the
        # BOARD destination (a second topic only the bridge reads). `_enabled_flag` is the raw
        # config flag: `enabled` below folds in the PAGE url, but a board-only state still needs
        # the flag to know alerting is on at all.
        self.board_url = board_url
        self._enabled_flag = bool(enabled)
        self._page_cap = page_cap_per_day
        self._today = _today or _datetime.date.today
        self._page_counts: dict[_datetime.date, int] = {}  # counted pages delivered per local day
        # 🔴 AN EMPTY LEDGER IS NOT A MEASURED ZERO (§∅). The counts live in memory, so a daemon
        # restart empties them, and on the day this process started the day's count covers only the
        # part of the day it has been up for. `_started_on` is the fact that lets every reader tell
        # a floor from a count. Row
        # `2026-11-08-a-restart-resets-the-page-count-and-board-streak-silently`.
        self._started_on = self._today()
        self._floor_disclosed: set[_datetime.date] = set()  # days whose floor this process has logged
        self.emails: list[str] = list(emails or [])  # ntfy `Email:` recipients for `send(..., email=True)`
        self.enabled = bool(enabled and url)
        self.context = context  # rich-alert schema v1: Where/Handle footer, appended by send()
        self._post = _post or _http_post  # resolved here (not a default arg) so tests can patch it
        self._last: dict[str, float] = {}  # dedupe key → monotonic ts of the last send
        # ── DELIVERY IS RECORDED, NOT JUST ATTEMPTED ────────────────────────────────────────────────
        # Failure was already logged; SUCCESS was silent and nothing was published anywhere. So
        # "delivered", "suppressed by dedupe" and "never attempted" were indistinguishable after the
        # fact, and the only way to know an alert arrived was to have been looking at your phone.
        # Measured 2026-08-11: 32 alerts FIRED in 24 h and the journal held exactly ONE delivery
        # outcome in 48 h — a failure. Nothing said whether the other 32 landed.
        #
        # That is the last line of defence for every silent-absence failure this daemon guards against
        # ("every failure mode here looks like a green box with a short file"), so its own health has
        # to be visible on the same surface as the capture it protects.
        self.delivered = 0  # ARRIVED, not attempted — the word `sent` blurs exactly that line
        self.failed = 0
        self.suppressed = 0
        self.last_ok: float | None = None  # wall-clock epoch of the last DELIVERED alert
        self.last_error: str | None = None  # why the last attempt failed; None once one succeeds
        self.last_title: str | None = None
        self.email_failed = 0  # extra-address publishes that did not arrive; the push itself did
        self._no_mail_topic_logged = False  # the "not an ntfy topic" line went out for this destination
        self.board_delivered = 0  # the board-tier subset of `delivered`
        self.board_failed = 0  # the board-tier subset of `failed`
        # ⚠️ THE DESTINATION, NOT THE TIER. A BOARD alert on a box with no `board_url` goes to the
        # PHONE topic. `send`'s docstring discloses that fallback, so the ROUTING is a decision.
        # Counting it as a board delivery is not: the board never saw the alert, and a reader of
        # `board_delivered` alone cannot tell the two apart. The live box has run exactly that
        # way since the tier split, because `board_webhook_url` stays unset (board #4509).
        # These two count the stand-in route on its own, so each counter states what its own
        # destination did. The pair is symmetric on purpose: without `board_fallback_failed`, a
        # board edge that reached nobody would leave no board-tier trace at all.
        self.board_fallback_delivered = 0  # BOARD alerts the PHONE topic took instead
        self.board_fallback_failed = 0  # the same stand-in route, and it did not arrive
        # ALERTS, not attempts: counted pages the daily cap rerouted, once each, when the board took the
        # alert or the journal recorded it. An attempt the board refused is in `board_failed` instead.
        self.cap_held = 0

    def _pages_on(self, day: _datetime.date) -> int:
        """Counted pages THIS PROCESS delivered on `day`. A day with no entry has none on record.

        🔴 ON THE START DAY THAT IS A FLOOR, NOT A MEASURED ZERO. The ledger lives in memory and a
        restart empties it, so pages an earlier process delivered earlier the same day are unknown
        (§∅). The cap still counts from the floor, which errs toward MORE pages and never fewer, and
        `_count_is_floor` carries the fact to every reader instead of leaving it in a docstring.
        """
        return self._page_counts[day] if day in self._page_counts else 0

    def _count_is_floor(self, day: _datetime.date | None) -> bool:
        """Does `day`'s count cover only part of the day? True on the day this process started, and
        on any earlier day a backwards clock step can ask about, because the earlier process's pages
        are unknown. False once a whole day has passed under this process.

        An absent date on either side answers True, because an unknown span is not a covered one
        (§∅): the clock can refuse a date here, and `send` already treats that as "count nothing".
        """
        if day is None or self._started_on is None:
            return True
        return day <= self._started_on

    @property
    def board_ready(self) -> bool:
        """A BOARD send can land: alerting is switched on and a board destination is configured."""
        return bool(self._enabled_flag and self.board_url)

    def stats(self) -> dict:
        """What the monitor shows. A notifier that has never delivered anything reports
        `last_ok: None`, which is a different state from "delivered a while ago" and must render as
        one — the same tri-state discipline `sdk_mode_actual` uses.

        `pages_today_covers_day` is the §∅ half of `pages_today`: it reads False while this process
        started today, where 0 means "none since the restart" and NOT "none today"."""
        today = self._today()
        return {
            "enabled": self.enabled,
            "delivered": self.delivered,
            "failed": self.failed,
            "suppressed": self.suppressed,
            "last_ok": self.last_ok,
            "last_error": self.last_error,
            "last_title": self.last_title,
            "emails": len(self.emails),
            "email_failed": self.email_failed,
            "board_configured": bool(self.board_url),
            "board_delivered": self.board_delivered,
            "board_failed": self.board_failed,
            "board_fallback_delivered": self.board_fallback_delivered,
            "board_fallback_failed": self.board_fallback_failed,
            "pages_today": self._pages_on(today),
            "pages_today_covers_day": not self._count_is_floor(today),
            "cap_held": self.cap_held,
        }

    async def send(
        self,
        title: str,
        message: str,
        *,
        key: str | None = None,
        dedupe_sec: float = 0.0,
        now: float | None = None,
        email: bool = False,
        tier: str = TIER_PAGE,
        cap_counted: bool = False,
        cap_exempt: bool = False,
    ) -> bool:
        """Fire one alert. Returns True only if it was actually delivered.

        `email=True` also asks ntfy to email the stored addresses (the `Email:` header): the first on
        the push, the rest through `mail_topic_url` once the push is delivered. With no address stored,
        the alert goes out as a plain push.

        `tier` picks the destination (#2614): PAGE posts to `url` (the phone topic), BOARD to
        `board_url` — or to `url` when no board destination is configured, so a box that has not
        set one keeps today's single-topic behaviour and the split takes effect when it does.
        That stand-in route counts as `board_fallback_delivered`, NEVER as `board_delivered`,
        and the delivery line names the route it reached.
        A counted PAGE (`cap_counted`, and not `cap_exempt` — daemon-down and low-disk are exempt)
        stops at the daily cap: past it the alert is NOT dropped, it is delivered to the board
        with a line saying the cap held it, or, with no board destination configured, logged at
        WARNING and counted as handled — the journal is the record of last resort."""
        board = tier == TIER_BOARD
        if board:
            dest = self.board_url or self.url
            if not (self._enabled_flag and dest):
                return False
        # ONE condition, not two: `enabled` is set as `bool(enabled and url)` in both `__init__` and
        # `configure`, so "enabled" already implies a URL — but that invariant lived across two
        # attributes and only a reader could see it. Stating it here makes it checkable, and mypy
        # stops reading `self.url` as possibly-None at the post below. Behaviour is unchanged.
        elif not (self.enabled and self.url):
            return False
        else:
            dest = self.url
        # THE STAND-IN IS A STATE OF THIS SEND, read once here and used by every arm below, so
        # no arm can decide the route differently from the arm that logged it.
        stand_in = board and not self.board_url
        route = _route_name(tier, stand_in)
        counted = not board and cap_counted and not cap_exempt
        today = self._today() if counted else None
        if counted and today is not None and self._pages_on(today) >= self._page_cap:
            if self.board_ready:
                held_message = (
                    f"{message}\n\nHeld by the daily page cap ({self._page_cap} per day) — "
                    "sent to the board instead of the phone."
                )
                handled = await self.send(title, held_message, key=key, dedupe_sec=dedupe_sec, now=now, tier=TIER_BOARD)
            elif self._in_repeat_window(key, dedupe_sec, now):
                return False  # the journal has this alert, and each address has its email
            else:
                _log.warning("alert %r held by the daily page cap; no board destination configured", title)
                handled = True
            if handled:
                self.cap_held += 1
            if handled and email and self.emails:
                # THE CAP LIMITS PAGES TO THE PHONE, NOT EMAILS (Tern ruling, board #23436). The critical
                # battery alert is the one that carries the email, and the cap dropped it with the page.
                # Each address gets it through the email-only topic, so no page goes with it and the
                # count of pages does not move. It goes out only when the held alert was handled: a
                # caller repeats an alert that was not, and would email each address again.
                text = f"{message}\n\n{self.context}" if self.context else message
                await self._email_the_rest(dest, {"title": title, "message": text}, skip=0)
            return handled
        if self._in_repeat_window(key, dedupe_sec, now):
            return False  # too soon — suppress the repeat
        self.last_title = title
        try:
            if self.context:
                message = f"{message}\n\n{self.context}"
            payload = {"title": title, "message": message}
            post_url, body = ntfy_publish(dest, payload)
            if email and self.emails and not board:
                ok = bool(await self._post(post_url, body, headers={"Email": self.emails[0]}))
            else:
                ok = bool(await self._post(post_url, body))
        except Exception as e:
            # SWALLOWING THE EXCEPTION MUST NOT ALSO SWALLOW THE EVIDENCE (CAPTURE-HOST-DEEP-AUDIT §C1).
            # A webhook must never crash capture — that part is right and stays. But this used to return
            # False with no log at ANY level, so a delivery that never happened was indistinguishable
            # from one that did: the caller latched, the operator was never told, and the journal held
            # nothing to find afterwards either. The alert is lost either way; the RECORD of losing it
            # need not be.
            _log.warning("alert %r not delivered to %s: %r", title, route, e)
            self.failed += 1
            if stand_in:
                self.board_fallback_failed += 1
            elif board:
                self.board_failed += 1
            self.last_error = f"{type(e).__name__}: {e}"
            self._reopen_after_failure(key, dedupe_sec, now)
            return False
        if not ok:
            _log.warning("alert %r rejected by %s (non-2xx)", title, route)
            self.failed += 1
            if stand_in:
                self.board_fallback_failed += 1
            elif board:
                self.board_failed += 1
            self.last_error = "rejected by the webhook (non-2xx)"
            self._reopen_after_failure(key, dedupe_sec, now)
            return False
        # LOGGED AT INFO ON SUCCESS TOO. Absence of a failure line is not evidence of delivery — that
        # asymmetry is what made 32 alerts unaccountable.
        _log.info("alert %r delivered to %s", title, route)
        self.delivered += 1
        if stand_in:
            self.board_fallback_delivered += 1
        elif board:
            self.board_delivered += 1
        elif counted and today is not None:
            self._page_counts[today] = self._pages_on(today) + 1
            if self._count_is_floor(today) and today not in self._floor_disclosed:
                # DISCLOSE THE RESTART WHERE THE NUMBER FIRST DECIDES SOMETHING. The ledger started
                # empty today, so this count is a floor, and the cap can let more pages through than
                # its own budget — never fewer. One line per day, at the first counted page.
                self._floor_disclosed.add(today)
                _log.info(
                    "alert page cap: page %d of %d today, counted from a ledger this process started "
                    "empty — pages delivered before the restart are unknown, so the cap can let more "
                    "through, never fewer",
                    self._page_counts[today],
                    self._page_cap,
                )
        self.last_ok = _time.time()
        self.last_error = None
        if email and not board:
            await self._email_the_rest(dest, payload)
        return True

    def _in_repeat_window(self, key: str | None, dedupe_sec: float, now: float | None) -> bool:
        """True when `key` alerted less than `dedupe_sec` ago; the repeat is counted as suppressed.
        Otherwise the window opens at `now`, before the post, so a second caller cannot send the same
        alert meanwhile. An alert with no key or no window never repeats."""
        if key is None or dedupe_sec <= 0:
            return False
        # ∅ An absent clock is refused, never read as t=0: a 0.0 stamp made every later repeat
        # compute `0.0 - 0.0 < dedupe_sec` and stay suppressed for good, not for one window.
        if now is None:
            raise ValueError("send(): a dedupe window needs `now`; an absent clock is not t=0")
        last = self._last.get(key)
        if last is not None and (now - last) < dedupe_sec:
            self.suppressed += 1  # counted: a suppressed alert is not a delivered one
            return True
        self._last[key] = now
        return False

    async def _email_the_rest(self, url: str, payload: dict, skip: int = 1) -> None:
        """Email the addresses after the first `skip` through the email-only topic. A failure here is
        counted and logged; it does not undo the push, which already arrived. `skip=0` emails each
        address: the page cap held the push that carries the first one."""
        if len(self.emails) > skip and not is_ntfy_topic(url):
            # `-mail` NAMES A SECOND NTFY TOPIC. On any other webhook the path is the token, so the old
            # code posted each alert to `<token>-mail`, a URL that the service does not know, and counted
            # a failed email each time. No publish goes out. The log says it once for each destination.
            if not self._no_mail_topic_logged:
                self._no_mail_topic_logged = True
                _log.warning(
                    "alert email: the webhook is not an ntfy topic, so %d of %d stored addresses get no email",
                    len(self.emails) - skip,
                    len(self.emails),
                )
            return
        for i, addr in enumerate(self.emails[skip:], start=skip + 1):
            try:
                post_url, body = ntfy_publish(mail_topic_url(url), payload)
                ok = bool(await self._post(post_url, body, headers={"Email": addr}))
            except Exception as e:
                _log.warning("alert email %d of %d not delivered: %r", i, len(self.emails), e)
                ok = None
            if not ok:
                if ok is not None:
                    _log.warning("alert email %d of %d rejected (non-2xx)", i, len(self.emails))
                self.email_failed += 1

    def _reopen_after_failure(self, key: "str | None", dedupe_sec: float, now: "float | None") -> None:
        """Let the repeat of an alert that did not arrive through after FAILED_ALERT_RETRY_SEC.

        Only the stamp of THIS attempt moves. A `reset`, a `configure` or a newer send during the post
        has already decided what the next occurrence does."""
        if now is not None and key is not None and self._last.get(key) == now:
            # `min`: a window shorter than the retry wait keeps its own length.
            self._last[key] = min(now, now - dedupe_sec + FAILED_ALERT_RETRY_SEC)

    def reset(self, key: str) -> None:
        """Forget a dedupe key so the NEXT occurrence alerts immediately (call when a sensor recovers)."""
        self._last.pop(key, None)

    def configure(self, url: str | None, enabled: bool, board_url=_UNSET) -> None:
        """Re-point the notifier at runtime, so a monitor edit applies WITHOUT restarting the daemon.

        Restarting to pick up a webhook change would drop every BLE link mid-night, which is a far worse
        outcome than the thing being configured. `enabled` is re-derived through the same `enabled and
        url` rule the constructor uses, so clearing the URL cannot leave alerting nominally "on" and
        silently dead.

        The dedupe ledger is CLEARED on a real change: those timestamps say "the operator has already
        been told", which is only true of the previous destination. Keeping them would silence the first
        alert to a newly-configured endpoint — precisely the one the operator is waiting for to confirm
        it works. An idempotent re-save (same URL, same flag) is not a change and leaves it intact, so
        clicking Save twice cannot be used to bypass dedupe.
        """
        changed = (url != self.url) or (bool(enabled and url) != self.enabled)
        if board_url is not _UNSET:
            changed = changed or (board_url != self.board_url)
            self.board_url = board_url
        self.url = url
        self.enabled = bool(enabled and url)
        self._enabled_flag = bool(enabled)
        if changed:
            self._last.clear()
            self._no_mail_topic_logged = False


# ── WILL THE BATTERY LAST THE NIGHT? (owner, 2026-11-04) ─────────────────────────────────────────────
# `battery_alert_step` speaks at 20 % and 10 %, when a cell is already low. A device can start a night at
# 35 % and still go flat before morning. Measured on the capture box from 2026-07-25 to 2026-11-04 from
# the `battery_pct` column of LINK.csv, as the drop from 21:00 to 07:00 on nights with no charge: the
# worst decile used 41 % on the Verity Sense (44 nights), 37 % on the O2Ring (46 nights) and 30 % on the
# H10 (82 nights, read in 10 % steps). These are the defaults, keyed on the configured model. A device
# sets its own figure with `night_need_pct`, and a model with no figure never alerts.
NIGHT_NEED_PCT = (("verity", 41), ("o2ring", 37), ("h10", 30))


def _need_figure(own) -> int | None:
    """One configured `night_need_pct` as a whole percent, or None when it is not a finite number
    from 1 to 100. A boolean is refused: `True` is not 1 percent."""
    if isinstance(own, bool) or not isinstance(own, (int, float, str)):
        return None
    try:
        v = float(own)
    except (ValueError, OverflowError):  # OverflowError: a whole number too large for a float
        return None
    return int(v) if _math.isfinite(v) and 1 <= v <= 100 else None


_NEED_WARNED: set[tuple[str, str]] = set()  # (device, bad value) pairs the log already named


def night_need_pct(dev: dict) -> int | None:
    """The battery percent a night can use on this device, or None when no figure is known.

    A device figure that does not read falls back to the figure of the model, with one WARNING for each
    device and value. `int(own)` once raised here. The caller is the device loop of `alert_poller`, which
    has no handler, so one bad value stopped every alert for the devices after it."""
    own = dev.get("night_need_pct")
    if own is not None:
        pct = _need_figure(own)
        if pct is not None:
            return pct
        seen = (str(dev.get("name")), repr(own)[:80])
        if seen not in _NEED_WARNED:
            _NEED_WARNED.add(seen)
            _log.warning(
                "night_need_pct of %s is %s, not a number from 1 to 100; the figure of the model is used",
                seen[0],
                seen[1],
            )
    model = str(dev.get("model") or "").lower()
    for key, pct in NIGHT_NEED_PCT:
        if key in model:
            return pct
    return None


def night_battery_short(pct, need: int | None, charging, hour: int) -> bool:
    """PURE: in the night-begin hours, is a device off its charger with less battery than a night uses?"""
    if pct is None or need is None or charging or hour not in NIGHT_BEGIN_HOURS:
        return False
    return pct < need


def night_battery_text(name: str, pct, need: int) -> tuple[str, str]:
    """PURE: the title and message for `night_battery_short`."""
    return (
        f"Tepna: {name} may not last the night",
        f"{name} reads {pct} %. The worst nights on record used {need} %. Charge it before you sleep.",
    )


def device_is_recording(connected: bool, last_data_mono: float | None, now: float, grace_sec: float) -> bool:
    """PURE: is the device actually PRODUCING DATA, or merely LINKED?

    `connected` is not `recording`, and conflating them cost a whole night. On 2026-07-29 the H10 lost
    its BlueZ bond and entered a connect→drop loop: it linked for 1–2 s, was torn down for being
    unauthenticated, retried ~70 s later, for four and a half hours. The alert loop keyed on
    `connected`, which is momentarily TRUE inside each doomed connect, so the operator got:

        23:54 offline → 00:18 RECONNECTED → 00:24 offline → 00:51 RECONNECTED
        00:57 offline → 03:31 RECONNECTED → 03:37 offline → 03:42 RECONNECTED → 03:48 offline

    Four "recovered" notices, and NOT ONE BYTE written after 23:48. Every all-clear was false, and the
    flapping turned a total outage into what read as a series of resolved blips.

    This is the lesson `cpap_harvest.blocking_devices` already learned one module over — "a sensor on
    its charger reports connected=True while producing nothing" — applied to the alert path, which
    never got it. Both are the house rule that a silent zero is the thing to catch.

    `grace_sec` exists because a device that has only just linked has not streamed yet and must not be
    called recording on the strength of the link alone. `last_data_mono is None` — nothing ever arrived
    this session — therefore reads as NOT recording, which is the honest answer and is precisely the
    state the H10 sat in all night."""
    if not connected or last_data_mono is None:
        return False
    return (now - last_data_mono) <= grace_sec


# ── LOW BATTERY ────────────────────────────────────────────────────────────────────────────────────
# Measured on vigil, 2026-10-13 → 10-23: the H10 coin cell read 90 % on 10-13, 50 % on 10-19, then
# 10 % for 3½ days, and the strap went silent on 10-23 at 06:29. The level was in every LINK row and on
# the monitor chip, and nothing pushed it. Owner ruling 2026-10-25: a push at 20 %, a push plus an email
# at 10 %.
#
# THE LATCH RE-ARMS ONLY WELL ABOVE THE THRESHOLDS. A coin cell recovers while it rests and sags under
# load: on 2026-10-19 the H10 read 50 %, then 90 % → 80 % → 10 % inside four minutes. Re-arming at the
# threshold itself would re-alert on every such bounce. At 50 % a rebound re-arms only after a real
# recovery (a new cell, a charge).
BATTERY_WARN_PCT = 20
BATTERY_CRIT_PCT = 10
BATTERY_REARM_PCT = 50


def battery_alert_step(pct, latched: int | None) -> tuple[int | None, int | None]:
    """PURE: which low-battery alert to send now, and the latch after it is delivered.

    `pct` is the device's latest battery reading (None = never read: no change, absence is not 0 %).
    `latched` is the lowest threshold already alerted this episode (None = none). Returns
    `(threshold_to_alert_or_None, next_latch)`. A reading that jumps straight past both thresholds
    sends the 10 % alert only, because that one carries the email."""
    if pct is None or isinstance(pct, bool) or not isinstance(pct, (int, float)):
        return None, latched
    if pct >= BATTERY_REARM_PCT:
        return None, None
    if pct <= BATTERY_CRIT_PCT:
        return (None, latched) if latched == BATTERY_CRIT_PCT else (BATTERY_CRIT_PCT, BATTERY_CRIT_PCT)
    if pct <= BATTERY_WARN_PCT and latched is None:
        return BATTERY_WARN_PCT, BATTERY_WARN_PCT
    return None, latched


def battery_voltage_note(mv) -> str:
    """PURE: the sentence a low-battery alert adds when the device also reports its cell voltage, else "".

    A fuel gauge can read low while the cell still holds charge: the Muse read 1 % for 3 h 54 min before its
    cell was empty (2026-11-22, 3.01 V). The voltage lets the reader of the alert see which one it is. No
    threshold is set on it, because one discharge to empty is on record."""
    return "" if mv is None else f" The cell reads {mv / 1000:.2f} V."


def offline_alert_due(down_since: float | None, now: float, threshold_sec: float) -> bool:
    """True when a device has been continuously offline for at least `threshold_sec`. `down_since` is the
    monotonic time it first went offline (None = currently connected → never due)."""
    return down_since is not None and (now - down_since) >= threshold_sec


def offline_alert_suppressed(optional: bool, ever_connected: bool) -> bool:
    """Should the offline alert stay QUIET for this device?

    Only for an `optional: true` device that has NEVER connected this session. The connect loop already
    draws this distinction — it logs "optional backup device not present — keeping a quiet eye out" once
    and backs off, deliberately, "instead of a warning every backoff cycle (the COOSPO spam)". The alert
    loop never asked, so the same absent strap produced the box contradicting itself, six minutes apart:

        INFO     COOSPO 808S 0022265: optional backup device not present — keeping a quiet eye out
        WARNING  alert: COOSPO 808S 0022265 has been offline for ~5 min — capture is missing it

    plus a webhook, on every service start (three in three days for a strap nobody was wearing).
    Capture is not "missing" a device that was never expected to join, and an alert channel that cries
    over a non-event is one an operator learns to ignore — which costs the alerts that matter.

    `ever_connected` is the whole nuance. An optional device that DID join and then dropped is a real
    event: it was contributing data and stopped, exactly what this alert is for. Silence is only correct
    for one that never showed up at all."""
    return bool(optional) and not ever_connected


def ring_identity_mismatch(expected, seen) -> str | None:
    """PURE impostor-shape check (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT §6.2 Mitigation C).

    `expected` is the operator-configured WIRE serial — `serial:` on the O2Ring device entry, the string
    the ring returns in its 0xE1 GET_INFO reply (2592302100 on the corpus ring). It is NOT the BLE-name
    id the capture filenames carry (`S8AW2100`); the two are different strings for one ring, and the
    audit brief's first draft named the wrong one. `seen` is what the connected peer actually answered.
    Returns the alert text when they differ, None when they match.

    No expectation configured ⇒ None. This is detection the operator opts into by writing the serial
    down; with nothing to compare against there is nothing to say, and a check that fires unconfigured
    would fire on every box that has not read this docstring. An EMPTY or ABSENT reply against a
    configured serial IS a mismatch — a peer that answers the identity query with no identity is
    exactly the shape of something that is not the ring.

    Detection, not prevention. The link is unbonded and the reply is plaintext, so an impostor that has
    read this repo can echo the right serial; what this catches is the cheap impostor and the WRONG RING
    — a replaced unit, a neighbour's O2Ring, a re-scanned random-static address that landed on the
    wrong device — and it says so on the monitor and the webhook instead of letting that link's data
    into the corpus unremarked."""
    exp = str(expected).strip() if expected is not None else ""
    if not exp:
        return None
    got = str(seen).strip() if seen is not None else ""
    if got == exp:
        return None
    shown = repr(got) if got else "no serial at all"
    return f"connected peer reports {shown}, config expects {exp!r}"


# Consecutive connects that ANSWERED the identity query and then delivered nothing. At the ring
# runner's 5→60 s reconnect backoff three of them is at least a minute of a peer that talks to us and
# never serves data. One is an ordinary dropped link and two is a reconnect landing on a drop, so
# neither earns an operator's attention; a run of three is the shape that is not the ring doing its job.
RING_BARREN_ALERT_N = 3


def ring_barren_connects(
    n: int, threshold: int = RING_BARREN_ALERT_N, *, storm_age_s: float | None = None, restarts_recent: int = 0
) -> str | None:
    """PURE check for the OTHER half of the impostor shape (§6.2 Mitigation C, clause 2).

    Clause 1 asks whether the peer says the right serial; this asks whether it does the right thing.
    A peer that answers the `0xE1` identity query and then never sends a single decodable frame is not
    a ring doing its job: the real one talks whether or not it is worn — frames are the LINK's
    heartbeat, which is exactly why the runner's stall guard counts frames and not vitals rows — so
    "identity, then silence" is not the signature of an unworn ring, an idle one, or a charging one.

    The two clauses are complementary rather than redundant, and each sees what the other cannot: an
    impostor that echoes the configured serial passes clause 1 and, if it cannot actually produce
    Viatom frames, fails this one; a wrong-but-real O2Ring streams perfectly and fails only clause 1.

    `n` is a run of CONSECUTIVE such episodes, reset by any episode that delivered a frame — and NOT
    reset by a connect that never reached identity. That is a link failure, which the offline alarm
    already reports; letting it clear this counter would let an alternating failure hide forever.

    ⚠️ THE FIRING IS THE SAME; THE EXPLANATION BRANCHES. An O2Ring restart storm produces exactly this
    shape — connect, identity, the ring restarts, no frames — so the alarm is a true positive either
    way (the link IS reaching something that serves no data). What must not happen is an operator
    being sent after an impostor when a KNOWN storm is the cause. `storm_age_s` is seconds since the
    last declared storm and `restarts_recent` counts recent session restarts; both are the CALLER's
    judgement, because the caller owns the attribution window (`capture.py`'s `_OXYII_STORM_MEMORY_S`)
    and mirroring it here would make two sources of truth for one number. Pass `storm_age_s=None`
    when no storm is attributable.

    ⚠️ CLAUSE 1's SILENCE IS DELIBERATELY *NOT* A DISCRIMINATOR, though it looks like the strongest
    one: a storming ring still answers `0xE1` with the configured serial, so "clause 2 fired and
    clause 1 did not" reads as evidence for a storm. It is evidence ONLY where a `serial:` is
    configured — unconfigured, clause 1 is inert and its silence means nothing whatever. Measured on
    vigil 2026-09-05: **zero** `serial:` keys in the box's config, so on the box that owns this
    hardware the inference would have been vacuous every time it was drawn."""
    if n < threshold:
        return None
    head = f"{n} consecutive connects answered the identity query and delivered no frames"
    if storm_age_s is not None:
        return (
            f"{head} — a restart storm tripped {storm_age_s / 60:.0f} min ago, so this is very "
            "likely the ring restarting, not an impostor"
        )
    if restarts_recent:
        return (
            f"{head} — the ring reported {restarts_recent} session restart(s) recently, a likelier "
            "cause than an impostor"
        )
    return f"{head} — this link reaches something that is not serving data"


# WHY THIS EXISTS, AND WHY IT IS NOT `missing`.
#
# On 2026-07-25 the Verity acknowledged four PMD streams `ok` at 23:51:23 and wrote nothing until
# 04:16:01 — 4 h 25 m — with the link up throughout (680 of 682 poll samples connected). The cause was
# an unbounded GATT read and is fixed; what was missing is anyone being TOLD.
#
# QC's `missing` cannot see it. `missing` means "this stream produced nothing all night", and the
# moment 04:16 arrived those streams had rows and stopped qualifying. The detectable signature of a
# frozen sensor is different and much sharper — and every clause below exists to exclude a false
# positive that would otherwise fire nightly:
#
#   silent while the night is still being written  — at dawn everything goes quiet; that is the night
#                                                    ending, not a fault (silence is measured against
#                                                    the night's newest write, so this is inherent).
#   connected                                      — out of range or switched off is a DIFFERENT fault
#                                                    and already has offline_alert_due.
#   not charging                                   — a docked ring is silent by design, every morning.
#                                                    Alerting on it teaches you to ignore alerts.
#   has written something                          — a device that produced nothing all night is
#                                                    `missing`, which already alerts. Two names for
#                                                    one fault is noise.
def _whole_count(v) -> int | None:
    """A row count: a whole number of 0 or more. A boolean and each other value give None."""
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else None


def sample_rows(st: dict) -> int | None:
    """The sample rows that a device status shows, or None when it shows none.

    The ring publishes `rows`. A Polar device publishes one `rows_<measurement number>` for each
    stream and no `rows`. `rows_lost` counts refused rows and `arrival_rows` counts the sidecar, so
    neither is a sample count.
    """
    got = []
    for key, value in st.items():
        if key == "rows" or (isinstance(key, str) and key.startswith("rows_") and key[5:].isdigit()):
            count = _whole_count(value)
            if count is not None:
                got.append(count)
    return sum(got) if got else None


# (sample rows, sidecar rows) of a device by its name, and of one of its streams by (name, number).
RowCounts = dict[str | tuple[str, str], tuple[int | None, int | None]]


def _stream_counts(st: dict) -> dict[str, tuple[int | None, int | None]]:
    """The (sample rows, sidecar rows) of each stream that publishes a sidecar count of its own.

    The key is the PMD measurement number as text: `rows_2` and `arrival_rows_2` are of stream "2"."""
    out = {}
    for key, value in st.items():
        if isinstance(key, str) and key.startswith("arrival_rows_"):
            num = key[len("arrival_rows_") :]
            out[num] = (_whole_count(st.get(f"rows_{num}")), _whole_count(value))
    return out


def _stream_name(num: str) -> str:
    """`ACC` for "2". A number that the PMD table does not hold stays a number."""
    return pmd.MEAS_NAME.get(int(num), num).upper() if num.isdigit() else num


def _sidecar_fault(rows: int | None, arr: int | None, before: tuple | None) -> str | None:
    """What a pair of counts says about the sidecar: no rows, a stop since `before`, or None for no fault."""
    if rows and arr == 0:
        return "has no rows"
    rows_before, arr_before = before or (None, None)
    if rows is None or rows_before is None or arr is None:
        return None
    return f"stopped at {arr} rows" if rows > rows_before and arr == arr_before else None


def arrival_snapshot(live: dict) -> RowCounts:
    """The counts of each connected device and of its streams, for `arrival_canary` at the next poll."""
    out: RowCounts = {}
    for name, st in (live or {}).items():
        if isinstance(st, dict) and st.get("connected"):
            out[name] = (sample_rows(st), _whole_count(st.get("arrival_rows")))
            for num, counts in _stream_counts(st).items():
                out[(name, num)] = counts
    return out


def arrival_canary(qc: dict, live: dict, prev: RowCounts | None = None) -> list[str]:
    """THE CANARY for the packet-arrival sidecar — streams whose offset floor has stopped being a floor.

    The sidecar exists so `min(arrival - device)` recovers the per-connection BLE offset, which works
    only because buffering is one-sided and therefore has a hard lower EDGE. Two things can silently
    take that away: the writer dying (rows stop while samples continue) and the edge smearing (a wedged
    stack, a clock step, a device that starts batching differently). Neither shows up in the data files,
    and without this both surface weeks later inside an analysis — which is exactly how the back-timed
    stamps this replaces went unnoticed for the whole corpus.

    ⚠️ THE SMEARED ARM IS RETIRED, and it is the last paragraph of this docstring coming true. It fired
    on EVERY stream on the first real night (2026-08-11). `floor_ok` demands the minimum sit within 5 ms
    of the 1st percentile; measured, true arrivals smear 29.3 / 42.0 ms (H10 acc / ecg) and
    155.1 / 590.6 ms (Verity ppg / acc). The premise was wrong, not the captures: BLE callback
    scheduling jitter is tens of milliseconds, so a 5 ms floor was never reachable — and the back-timed
    per-sample stamps this sidecar replaced smeared 27-115 ms, i.e. THE SAME ORDER.

    The arm goes rather than getting a looser threshold, because the quantity stopped mattering: the H10
    certified with `agree = 4.5 ms` DESPITE a 42 ms floor smear, since the lower envelope does not need
    a sharp edge. `clock_offset.estimate`'s `certified` is what a consumer actually spends. Re-tuning the
    number would have kept a check that measures something real and irrelevant, and paged someone nightly
    to say so. `floor_spread_ms` stays in the QC report as a diagnostic.

    What remains is the failure nothing else can see:
      * DEAD — the device is connected and writing samples, but its sidecar row count is not advancing.
               The write is wrapped in a bare `except: pass` (telemetry must never disturb the data
               callback), so a persistent failure is invisible by construction. It stayed correctly
               silent across all 159,607 rows of the first real night.

    DEAD has two tests. The first is a sidecar with no rows while the device has sample rows. The
    second needs `prev`, the `arrival_snapshot` of the poll before: the sample rows are above those of
    `prev` and the sidecar rows are equal to those of `prev`. A sidecar that stops after its first row
    passes the first test, and only the second one finds it. A count below that of `prev` is a new
    session, which is no fault.

    A Polar device also publishes a sidecar count for each stream, `arrival_rows_<number>`. The same two
    tests run on each stream, because the count of the device grows while one stream of two still adds
    rows. A fault of the whole device gives one message, and its streams give none.
    """
    out = []
    for name, st in (live or {}).items():
        # A NON-DICT STATUS IS NAMED, NOT STEPPED OVER. `st.get` on a str raises an error naming neither
        # the device nor the value, and the poller's handler swallows it — which is how `'str' object has
        # no attribute 'get'` reddened three PRs on main with nobody able to say which device produced
        # it. Reported as what it is: a status entry that is not a status. `None` stays legal — an absent
        # status is an unknown state, which both functions already read as no evidence.
        if st is not None and not isinstance(st, dict):
            raise TypeError(f"live status for {name!r} is {type(st).__name__}, not dict: {st!r:.120}")
        if not st or not st.get("connected"):
            continue
        before = prev or {}
        # Only a device that is DEMONSTRABLY producing data can have a dead sidecar. `arrival_rows` is
        # absent on non-PMD devices and None before the first frame — neither is a fault.
        fault = _sidecar_fault(sample_rows(st), _whole_count(st.get("arrival_rows")), before.get(name))
        if fault:
            # The whole sidecar is dead, so each stream is. One message says it.
            out.append(f"{name} — writing samples but the arrival sidecar {fault}")
            continue
        for num, (rows, arr) in _stream_counts(st).items():
            fault = _sidecar_fault(rows, arr, before.get((name, num)))
            if fault:
                out.append(f"{name} — writing {_stream_name(num)} samples but its arrival sidecar {fault}")
    return out


# ── ONE PAUSE, ONE NAME ─────────────────────────────────────────────────────────────────────────────
# `_POLAR_PAUSED` is added to in exactly ONE place — inside `capture.polar_offline_op`, immediately
# after the single offline slot is taken — so a member of that set means an offline-recording op holds
# this address. A charger pull never puts an address there.
#
# THE TWO PREDICATES BELOW READ THAT ONE SET WITH ONE MEMBERSHIP TEST, and they used to name the result
# twice: `explained_silence` answered `offline-op` and `silence_owner` answered `charger-pull`. Neither
# subsumed the other, because the first also knows `charging` and `not-worn` and the second also knows
# `stored-pull`. So a reader correlating a frozen-stream suppression with a night-ended suppression for
# one device read TWO subsystems for one pause — which is the borrowed reason both docstrings say a NAME
# rather than a boolean exists to prevent (residue `2026-11-01-two-predicates-name-one-polar-pause-differently`).
#
# THE NAME FOLLOWS THE JOURNAL, which has declared that pause as `offline-recording op — live capture
# paused` since `briefs/SOLID-NIGHT-2026-09-23-BRIEF.md` — 8,369 of 8,956 such lines on the box carry the
# ADDRESS alone (`loss_audit.read_journal`), so the address is the key a reader correlates on and the op
# is what owns the device. `charger-pull` named neither the owner nor the set's producer.
POLAR_PAUSE_NAME = "offline-op"


def polar_pause_reason(addr: str | None, paused_addrs: Iterable[str] | None) -> str | None:
    """PURE: `POLAR_PAUSE_NAME` when a Polar offline-recording op holds this address, else None.

    The one home for BOTH halves of that question — the membership test and the word for it. A caller
    that spells either one itself is how one pause came to have two names.

    An absent `addr` and an absent set are both the question being unanswerable, which is never evidence
    of a pause (§∅): a device whose address we do not know is not thereby paused."""
    if not addr or paused_addrs is None:
        return None
    return POLAR_PAUSE_NAME if addr in set(paused_addrs) else None


# ── A SILENCE THE BOX ITSELF CAUSED IS NOT A FAULT ──────────────────────────────────────────────────
# MEASURED on the box 2026-11-01 15:00: the ring and the Sense had written nothing for ~1750 s and the
# connected-but-silent rule fired, so the watchdog restarted the daemon mid-afternoon. Both silences were
# explained and neither state was readable here. The Sense was in an offline-recording op, which holds
# `_POLAR_PAUSED` and the connect lock by design, and the ring was off the finger.
#
# The charger clause has been here since the rule was written, and it is the SAME KIND of clause: a state
# in which the device sends nothing BY DESIGN. The sibling encoding `cpap_harvest.blocking_devices` reads
# all three, and `classify_adapter_health` reads charging and worn — so this was the one consumer of the
# rule that knew only one of them.
#
# NAMED, not a boolean, so a consumer can say WHICH state explained a silence rather than borrow a
# reason — "charging" and "offline-op" call for different follow-ups, and §∅'s rule about a borrowed
# reason applies to a suppression as much as to a null. `None` means nothing explains the silence, and
# that is the only state the rule alerts on. No consumer logs the name yet; `frozen_devices` reads the
# decision, not the word.
#
# UNKNOWN IS NEVER AN EXPLANATION. `worn` is absent on a device with no wear detection and None before
# the first frame, so the test is `is False` — the device SAID it is off the body. An absent key explains
# nothing and the silence still alerts.
def explained_silence(st: dict, paused_addrs: Iterable[str] | None = None) -> str | None:
    """Name why a connected device is expected to be silent, or None when nothing explains it.

    `st` is one entry of STATUS["devices"]. `paused_addrs` is `gate_state()["polar_paused"]` — the
    addresses whose live capture a Polar offline-recording op has paused, read through
    `polar_pause_reason` so this answer and `silence_owner`'s are one word. It is optional and defaults
    to nothing known, so an older caller keeps the charger-and-worn answer rather than a wrong one."""
    if st.get("charging"):
        return "charging"
    if st.get("worn") is False:
        return "not-worn"
    return polar_pause_reason(st.get("address"), paused_addrs)


def frozen_devices(
    qc: dict,
    live: dict,
    threshold_sec: float,
    paused_addrs: Iterable[str] | None = None,
    data_age: dict | None = None,
) -> list[str]:
    """Devices that are connected and awake but have stopped producing data.

    `qc` is a nightqc.summarize() result (each device carries `silent_sec`, seconds since its last
    write measured against the night's newest write). `live` is STATUS["devices"]. A device missing
    from `live` is never reported — an unknown state is not evidence of a fault.

    `paused_addrs` carries the offline-op pauses, so a silence this box caused is not a fault — see
    `explained_silence` above, which decides and NAMES every such state.

    `data_age` maps a device name to the seconds since live samples last ARRIVED (`capture._LAST_DATA`).
    A device whose samples arrived within `threshold_sec` is not silent, whatever the file scan says.
    MEASURED 2026-11-01: the alert said "Sense silent 182 min" and "H10 silent 321 min" at 13:26, at
    14:23 and again at 22:22. The figures did not move across nine hours, because the scan read a night
    folder whose files had stopped changing. Each time the device had just connected and its samples
    were arriving. An absent entry is no evidence, so the file scan still decides for that device."""
    out = []
    # THE SUMMARY SIDE OF THE GUARD BELOW, and it was the half still open. The `live` check further
    # down names a non-dict status; this one names a non-dict SUMMARY, and until it existed the exact
    # error that check was written to abolish — `'str' object has no attribute 'get'` — still had a
    # live path through `d.get("name")`. It reddened three PRs and `main` itself three times on
    # 2026-09-24, and nobody could say which value produced it, because the message names neither the
    # producer nor the object.
    #
    # ⚠️ THE TYPE IS CHECKED BEFORE THE LOOP, NOT ONLY INSIDE IT, and that is the interesting half: a
    # STRING is iterable. `for d in "H10"` is perfectly legal, yields 'H', '1', '0', and would report a
    # fault about devices that do not exist rather than failing outright — a fabricated finding, which
    # is worse than a crash (§∅).
    devs = qc.get("devices") or []
    if not isinstance(devs, (list, tuple)):
        raise TypeError(f"qc summary 'devices' is {type(devs).__name__}, not a list: {devs!r:.120}")
    for i, d in enumerate(devs):
        if not isinstance(d, dict):
            raise TypeError(f"qc summary device[{i}] is {type(d).__name__}, not dict: {d!r:.120}")
        name, silent = d.get("name"), d.get("silent_sec")
        if not name or silent is None or silent < threshold_sec:
            continue
        st = live.get(name)
        # named, not stepped over — see the same guard in `arrival_canary`
        if st is not None and not isinstance(st, dict):
            raise TypeError(f"live status for {name!r} is {type(st).__name__}, not dict: {st!r:.120}")
        if not st or not st.get("connected") or explained_silence(st, paused_addrs):
            continue
        age = (data_age or {}).get(name)
        if age is not None and age < threshold_sec:
            continue  # its samples are arriving now: the scan is reading old files
        out.append(name)
    return out


# ── THE RING POWERS ITSELF OFF AFTER A DOFF, AND THAT IS NOT AN OUTAGE ──────────────────────────────
# MEASURED on device S8AW2100 over 244 harvested sessions (2026-07-25 → 2026-09-07), taking each
# session's last worn frame → its last frame. The ~120 s figure itself is NOT new here: it was recorded
# on 2026-07-17 (`briefs/O2RING-PROTOCOL-2026-07-17-BRIEF.md`, "powers off ~120 s after doff … the
# harvest window is therefore that ~120 s"). What this block adds is the distribution, the 2026-08-27
# discontinuity below, and the consequence that the figure is no longer observable on recent nights.
#
#     the ring's OWN power-off timer   n=23   min 116.7  median 121.9  max 123.0  sd 1.18
#     our doff-triggered PULL settle   n=18   min  46.4  median  47.9  max  57.6  sd 2.33
#
# ⚠️ THE SECOND BAND IS THE PULL SETTLE, NOT THE POWER DROP — this said "our not-worn drop" until
# 2026-09-07 and that named the wrong knob. `pull.notworn_settle_sec` (45 s, capture.py:7001) is what
# produces 47.9 s; `power.drop_not_worn_sec` is 180 s and is a different mechanism entirely. The
# distinction is not cosmetic: 180 s is LONGER than the ring's own ~121.9 s idle timer, so the power
# drop can never fire for this device — it has powered itself off first. `capture.py:6863` states it
# outright, that `notworn_pull_due` is "the only reachable trigger for a coin-cell device". A reader
# who wanted to move that 48 s would therefore change `drop_not_worn_sec` and see nothing happen.
#
# ⚠️ THE TWO BANDS ARE SEPARATED IN TIME, NOT MIXED, and that is what makes 121.9 s a HARDWARE figure
# rather than a mixture of the ring and us: every 110-130 s observation is on or before 2026-08-26, and
# every 40-60 s observation is on or after 2026-08-27. Since 08-27 the doff pull takes the link at
# ~48 s and so we no longer reach the ring's timer at all. Do not re-derive this number from recent
# nights — it is not observable there any more.
#
# So the sequence after a doff is: contact lost → we drop at ~48 s → connect + pull `latest` (27 s
# measured 2026-09-07) → the ring's own idle timer expires at ~122 s and IT POWERS OFF. From then on it
# does not advertise, and every scan correctly reports absence. The daemon read that absence as a fault:
# a 180 s reconnect backoff spent against a radio that is off, and at 5 minutes
#
#     WARNING  alert: Wellue O2Ring-S has been offline for ~5 min — capture is missing it
#
# which is false twice over — the ring is not missing, and capture is not missing anything, because the
# pull that preceded the power-off already took the data off it.
RING_IDLE_TIMER_S = 121.9  # the measured power-off timer (n=23, sd 1.18) — see above
RING_IDLE_EXPECT_MAX_S = 8 * 3600  # how long "expected" may last before it becomes a real absence


# A STREAM THAT RAN TO A MORNING STOP IS A NIGHT THAT ENDED, NOT A SENSOR THAT WENT MISSING. A Polar
# Sense live-streams all night and its not-worn pull often times out, so no pull licenses its silence and
# `powered_off_after_pull` stays False. Measured 2026-11-01: the Sense streamed until 05:43:40, the owner
# switched it off, and at 05:48 the box sent "has been offline for ~5 min — capture is missing it". The
# live file held every sample up to the switch-off, so capture was missing nothing.
#
# The box cannot see WHY a link stopped: a switch-off, the charger, a flat battery and a strap out of
# range all end the same way. Two observed facts separate the end of a night from a fault, and both must
# hold: the stream ran long enough to be a night (4 h), and it stopped in the morning (local 04:00 to
# 11:59). A stop at 02:00, or after 40 min, still raises the offline alarm.
STREAM_NIGHT_MIN_S = 4 * 3600
STREAM_MORNING_HOURS = range(4, 12)


# WAIT FOR THE DOFF PULL BEFORE CALLING A STREAM'S END. MEASURED 2026-11-02: the box sent the ring's
# "No pull completed for this device" note at 04:10:40, and the ring's doff pull completed at 04:10:45.
# The doff pull settles for ~48 s and the pull takes ~27 s (see `RING_IDLE_TIMER_S` above). Three
# minutes after the last sample, a pull that will complete has completed, and the pulled-night note
# speaks instead of the false "No pull completed".
STREAM_END_HOLD_S = 180.0


def stream_end_settled(last_mono: float, now_mono: float) -> bool:
    """Has the last sample aged past the doff-pull window, so a pull outcome is known?"""
    return now_mono - last_mono >= STREAM_END_HOLD_S


# A SHORT WEAR IS NOT A NIGHT. MEASURED 2026-11-01: the ring sent "night ended" four times between
# 14:09 and 14:31 local, once after each daytime wear of a few minutes, and the H10 sent one at 14:33.
# The pull after each wear was real, so the silence is still licensed. Only the note goes.
#
# AN UNKNOWN SPAN IS A NIGHT ONLY IN THE MORNING. After a restart `stream_since` starts empty, so the span
# is unknown, and the note must not name a night the box never saw. Measured on the capture box 2026-11-23:
# the ring streamed unworn for 4 min and powered off at 20:14, a deploy restarted the daemon at 20:58, and
# at 20:59 the box sent "night ended". The other two notes sent within 5 min of a daemon start in those
# 14 days fell between 04:00 and 11:59, the hours `STREAM_MORNING_HOURS` already names as a night's end.
NIGHT_NOTE_MIN_S = 3600.0


def worth_a_night_note(first_mono: float | None, last_mono: float | None, hour: int) -> bool:
    """PURE: did the episode run long enough to call its end a night? `hour` is the local hour now, and it
    decides alone when the span is unknown."""
    if first_mono is None or last_mono is None:
        return hour in STREAM_MORNING_HOURS
    return last_mono - first_mono >= NIGHT_NOTE_MIN_S


def stream_ended_in_the_morning(streamed_sec: float | None, stop_hour: int) -> bool:
    """Did a live stream run a whole night and stop in the morning? `streamed_sec` is the span from the
    first to the last sample of this recording episode, or None when no sample arrived in it."""
    return streamed_sec is not None and streamed_sec >= STREAM_NIGHT_MIN_S and stop_hour in STREAM_MORNING_HOURS


# A SHORT GAP DOES NOT SPLIT A NIGHT, AND A RESTART DOES NOT ERASE ONE. Measured on the capture box from
# 2026-11-16 to 2026-11-24: the headband drops its link about every 3 h and is back within 3 min. Each
# return started the span again, so the last piece (30 min to 2 h 49 min) was never a night. The box sent
# a false "offline" alert for the headband on 7 of those 9 mornings, and paged on three. A daemon restart
# erased the span of a Polar the same way (2026-11-08, 2026-11-19, 2026-11-23, 2026-11-24). On 11-24 one
# strap taken off at 05:01 drew four alerts, one for each restart that followed.
#
# So the night span is kept apart from `stream_since`, crosses a gap of up to `SPAN_GAP_S`, and is saved
# in the quiet state. `stream_since` still starts again at every gap, because a pull must follow the
# stream it collected (`powered_off_after_pull`).
SPAN_GAP_S = 1800.0


def night_span(
    prev: tuple[float, float] | None, data: float, *, after_gap: bool, reported: bool
) -> tuple[float, float]:
    """PURE: the `(first, last)` sample times of the night span, extended by a sample at `data`.

    `after_gap`: the stream comes back from a silence. `reported`: the night-ended note of `prev` went
    out, so a wear after it is a new span, however soon it follows."""
    if prev is None or (after_gap and (reported or data - prev[1] > SPAN_GAP_S)):
        return (data, data)
    return (prev[0], data)


def span_last(span: tuple[float, float] | None, last_data: float | None) -> float | None:
    """PURE: the last sample known, from this process or from the span an earlier process saved."""
    return last_data if last_data is not None else span[1] if span is not None else None


# A DOCKED DEVICE IS NEITHER RECORDING NOR MISSING. Measured on the capture box 2026-11-01: the ring on
# its charger kept a link and sent PPG samples, so at 07:21:45 the box sent "is recording again" while the
# ring logged that it was on its charger and not recording. At 08:09:52 the ring and the Sense, both
# linked and on their chargers, raised "linked but recording nothing". `charging` is the device's own
# flag (ring batt_state, Polar PMD "in charger"). The flag is read only while the link is up: a
# disconnected device keeps its last value, which can be stale.
def on_charger(connected: bool, charging) -> bool:
    """PURE: is this device linked and on its charger right now?"""
    return bool(connected and charging)


# ── THREE DEVICE STATES THAT REACHED NO PHONE (owner, 2026-11-04) ──────────────────────────────────────
# 1. A NIGHT THAT ENDS ON THE DOCK. The night-ended note fired only when a device went SILENT after a
#    completed pull. A Verity Sense on its dock stays LINKED and answers every PMD START with
#    `in_charger`, so it never goes silent. On 2026-11-04 it recorded 22:50 to 04:24, docked at 04:25,
#    and the operator got no note. `alert_poller` now sends the same note when a device that held a
#    night episode reaches its charger, once per night through the same `ended_noted` latch.
# 2. ON, AND NOT ON A BODY. `_WORN_SINCE` holds the monotonic second the worn verdict went False. A
#    device that keeps sending samples while that verdict stays False for `NOT_WORN_ALERT_SEC` is
#    running on a desk or a bedside table. 600 s is pre-stated: a real wear is never not-worn for
#    minutes (see `capture._DROP_NOT_WORN_SEC`), and the alert must not race the 180 s power drop.
#    Samples must be recent (`NOT_WORN_DATA_WINDOW_SEC`), so a device that powered itself off with a
#    stale not-worn clock does not alert. 300 s covers the H10's 90 s reconnect-and-check cycle.
# 3. STREAMING ON THE DOCK. In SDK mode a Verity Sense can accept a START on its charger
#    (`briefs/POLAR-VERITY-DEVICE-SURFACE-2026-08-03-BRIEF.md` §5). Samples that arrive after the dock
#    began are a device turned on in its charger, not a wear.
NOT_WORN_ALERT_SEC = 600.0
NOT_WORN_DATA_WINDOW_SEC = 300.0


def not_worn_while_running(
    worn_since: float | None,
    last_data: float | None,
    now: float,
    grace_sec: float = NOT_WORN_ALERT_SEC,
    window_sec: float = NOT_WORN_DATA_WINDOW_SEC,
) -> bool:
    """PURE: has a device sent samples while not worn for at least `grace_sec`? A grace of 0 or less
    turns the alert off. All times are monotonic seconds."""
    if grace_sec <= 0 or worn_since is None or last_data is None:
        return False
    return now - worn_since >= grace_sec and now - last_data <= window_sec


def not_worn_text(name: str, minutes: float) -> tuple[str, str]:
    """PURE: the title and message for `not_worn_while_running`."""
    return (
        f"Tepna: {name} not worn",
        f"{name} is on and sends data, but it has not been on a body for {int(minutes)} min.",
    )


#: Refused frames of one stream before the box sends an alert. A frame holds 0.2 s to 1.3 s of samples, so
#: ten frames are a few seconds: one damaged type byte does not reach it, a wrong type does at once.
REFUSED_FRAMES_MIN = 10


def refused_streams(dev_status: dict) -> list[tuple[str, str, int]]:
    """PURE: `(stream, frame type, frames)` for each stream of ONE device status whose frames the decoder
    refuses. The type of a stream does not change by itself, so such a stream is empty for the whole night."""
    return [
        (s, r["type"], r["frames"])
        for s, r in sorted((dev_status.get("pmd_refused") or {}).items())
        if r["frames"] >= REFUSED_FRAMES_MIN
    ]


def refused_stream_text(name: str, stream: str, kind: str, frames: int) -> tuple[str, str]:
    """PURE: the title and message for a stream of `refused_streams`."""
    return (
        f"Tepna: {name} {stream} is not saved",
        f"{name} sends {stream} frames of type {kind}, and this box has no reader for that type. "
        f"It refused {frames} frames. The {stream} of this night is lost until the decoder is updated.",
    )


def streams_on_charger(last_data: float | None, docked_since: float, now: float, grace_sec: float) -> bool:
    """PURE: did samples arrive after the dock began, and are they still recent? Monotonic seconds."""
    return last_data is not None and last_data > docked_since and now - last_data <= grace_sec


def dock_stream_text(name: str, sdk_mode) -> tuple[str, str]:
    """PURE: the title and message for `streams_on_charger`. `sdk_mode` None means the device did not say."""
    mode = {True: "on", False: "off"}.get(sdk_mode, "unknown")
    return (
        f"Tepna: {name} streams on its charger",
        f"{name} is on its charger and sends samples (SDK mode {mode}). These samples are not a wear.",
    )


def dock_night_text(name: str) -> tuple[str, str]:
    """PURE: the night-ended note for a device whose night ended on its charger."""
    return (
        f"Tepna: {name} night ended",
        f"{name} went onto its charger after the night. Its live data is on the box.",
    )


# THE QC POLLER'S LATCHES SURVIVE A RESTART, AS THE QUIET STATE BELOW DOES. The poller held in memory
# the day it sent the morning digest and the nights it reported as having a gap. Measured on the capture
# box from 2026-10-19 to 2026-11-01: 5 of 19 "Tepna night QC" digests and 5 of 7 "night has a gap" alerts
# were repeats. Each repeat followed a daemon restart, and three gap repeats came at 16:26, 20:14 and
# 23:35, many hours after the night they named. The box keeps the latest `QC_LATCH_KEEP` nights.
QC_LATCH_NAME = "qc-alert-latch.json"
QC_LATCH_KEEP = 14


def qc_latch_restored(saved) -> tuple[_datetime.date | None, set[str]]:
    """PURE: the digest date and the gap-alerted nights from a saved latch. Bad parts read as absent."""
    if not isinstance(saved, dict):
        return None, set()
    digest = None
    raw = saved.get("digest_sent")
    if isinstance(raw, str):
        try:
            digest = _datetime.date.fromisoformat(raw)
        except ValueError:
            digest = None
    gaps = saved.get("gap_alerted")
    nights = {n for n in gaps if isinstance(n, str)} if isinstance(gaps, list) else set()
    return digest, nights


def qc_latch_to_save(digest_sent: _datetime.date | None, gap_alerted: Iterable[str]) -> dict:
    """PURE: the latch to write, with only the latest `QC_LATCH_KEEP` nights."""
    return {
        "digest_sent": digest_sent.isoformat() if digest_sent is not None else None,
        "gap_alerted": sorted(gap_alerted)[-QC_LATCH_KEEP:],
    }


# THE SOLID-NIGHT VERDICT GOES OUT WITH THE OTHER ALERTS (owner order, board thread 7, 2026-11-03).
# When the box judges a night, the operator reads the verdict on ntfy, once per night and status. The rig
# ntfy-board-bridge posts each vigil message to the board, so this one publish also reaches the session
# that investigates (owner ruling, board #3128). The latch survives a restart, as the QC latch does. A
# latch written before that ruling also holds a `prompt` list: the reader ignores it, the next write drops it.
SOLID_LATCH_NAME = "solid-alert-latch.json"
SOLID_LATCH_KEEP = 62


def solid_key(night: str, status: str) -> str:
    """PURE: the latch key. A night re-judged to a DIFFERENT status is a new event; the same one is not."""
    return f"{night}:{status}"


def solid_latch_restored(saved) -> set[str]:
    """PURE: the ntfy-sent keys from a saved latch. A bad latch, or a bad key, reads as absent."""
    raw = saved.get("ntfy") if isinstance(saved, dict) else None
    return {k for k in raw if isinstance(k, str)} if isinstance(raw, list) else set()


def solid_latch_to_save(ntfy: Iterable[str]) -> dict:
    """PURE: the latch to write, with only the latest `SOLID_LATCH_KEEP` keys."""
    return {"ntfy": sorted(ntfy)[-SOLID_LATCH_KEEP:]}


def solid_alert_text(night: str, s: dict) -> tuple[str, str]:
    """PURE: the ntfy title and message for one verdict. The reason and the run statement are the judge's
    own words; with neither, the message says only what the status is."""
    status = s.get("status")
    parts = [str(s[k]) for k in ("reason", "statement") if s.get(k)]
    return f"Tepna: night {night} {status}", " — ".join(parts) or f"The solid-night judge reads {status}."


# THE QUIET STATE SURVIVES A RESTART. The poller holds in memory which device completed a pull and which
# night it already reported as ended. Measured on the capture box 2026-11-01: the deploy restart at
# 07:01:46 cleared that memory, and at 07:07:45 the box sent three "sensor offline" alarms for devices
# whose night had ended and been pulled at 05:44 to 05:47. The 08:03:52 restart did it again at 08:09:52.
# The box saves the stamps as wall-clock epoch seconds, because a monotonic clock does not carry across
# a restart or a reboot. A night-ended stamp has no expiry (see `quiet_licence_holds`).
QUIET_STATE_NAME = "alert-quiet.json"


# THE NIGHT-ENDED QUIET HOLDS UNTIL THE NEXT NIGHT BEGINS, NOT FOR A FIXED 8 H. Measured on the capture
# box from 2026-10-19 to 2026-11-01: one alert, 2026-10-29 12:22, said a device "has been offline for
# ~481 min — capture is missing it". The device had ended its night that morning and was off by design.
# Board #2972 (Kestrel, CLAUDE.md §7) ruled that the licence ends when the device records again or when
# the next night begins.
#
# A night begins when a device starts a recording episode between local 18:00 and 03:59. The 18:00 edge
# is the owner's 2026-10-05 ruling, "a recording begins at the first donning after 18:00"
# (`nightqc._NIGHT_BEGIN_H`); the 04:00 edge is where `STREAM_MORNING_HOURS` starts. The box reads the
# start from a worn device, never from the clock alone: a clock edge at 18:00 would raise an alarm for
# every device on every evening before bedtime. So a device left off while another one records raises the
# offline alarm, and its minutes count from that start. A night with no device worn raises nothing,
# because the box cannot tell it from a night away from home.
NIGHT_BEGIN_H = 18
NIGHT_BEGIN_HOURS = frozenset(range(NIGHT_BEGIN_H, 24)) | frozenset(range(0, STREAM_MORNING_HOURS.start))


def begins_a_night(hour: int) -> bool:
    """PURE: does a recording episode that starts at this local hour begin a night?"""
    return hour in NIGHT_BEGIN_HOURS


def quiet_licence_holds(stamp: float | None, night_began: float | None) -> bool:
    """PURE: does a night-ended `stamp` still license silence? It holds until a night begins after it.

    Both are monotonic seconds. `night_began` is the start of the latest night the poller saw, or None."""
    return stamp is not None and (night_began is None or night_began < stamp)


def quiet_state_to_save(
    pull_ok: dict,
    ended_at: dict,
    mono_now: float,
    wall_now: float,
    night_began: float | None = None,
    spans: dict | None = None,
) -> dict:
    """PURE: the monotonic stamps as wall-clock epoch seconds, for the file a restart reads back."""
    return {
        "spans": {n: [wall_now - (mono_now - t) for t in s] for n, s in sorted((spans or {}).items())},
        "pull_ok": {n: wall_now - (mono_now - t) for n, t in sorted(pull_ok.items())},
        "ended": {n: wall_now - (mono_now - t) for n, t in sorted(ended_at.items())},
        "night_began": None if night_began is None else wall_now - (mono_now - night_began),
    }


def _restored_stamp(wall, mono_now: float, wall_now: float, max_age: float | None) -> float | None:
    """One saved wall stamp as a monotonic one, or None for a non-number, a number that is not finite, a
    future or a too-old stamp."""
    if isinstance(wall, bool) or not isinstance(wall, (int, float)):
        return None
    try:
        # The JSON reader accepts NaN, Infinity and an integer of any size. NaN passed both comparisons
        # below and came back as a NaN stamp, which `quiet_licence_holds` reads as a licence with no end.
        if not _math.isfinite(wall):
            return None
    except OverflowError:
        return None
    age = wall_now - wall
    if age < 0 or (max_age is not None and age >= max_age):
        return None
    return mono_now - age


def night_began_restored(saved, mono_now: float, wall_now: float) -> float | None:
    """PURE: the saved start of the latest night, as a monotonic stamp, or None."""
    if not isinstance(saved, dict):
        return None
    return _restored_stamp(saved.get("night_began"), mono_now, wall_now, None)


def spans_restored(saved, mono_now: float, wall_now: float) -> dict[str, tuple[float, float]]:
    """PURE: `{name: (first, last)}`, the saved night spans as monotonic stamps.

    A span whose last sample is older than `SPAN_GAP_S` is dropped: the next sample begins a new one."""
    rows = saved.get("spans") if isinstance(saved, dict) else None
    out: dict[str, tuple[float, float]] = {}
    for name, pair in rows.items() if isinstance(rows, dict) else ():
        if not isinstance(pair, list) or len(pair) != 2:
            continue
        first = _restored_stamp(pair[0], mono_now, wall_now, None)
        last = _restored_stamp(pair[1], mono_now, wall_now, SPAN_GAP_S)
        if first is not None and last is not None and first <= last:
            out[name] = (first, last)
    return out


def quiet_state_restored(
    saved, mono_now: float, wall_now: float, max_age: float = RING_IDLE_EXPECT_MAX_S
) -> tuple[dict, dict]:
    """PURE: `(pull_ok, ended)`, each `{name: monotonic stamp}`, from what `quiet_state_to_save` wrote.

    A stamp in the future (the wall clock moved back) and a value that is not a number are dropped, and so
    is a `pull_ok` stamp older than `max_age`. An `ended` stamp has no age bound: the next night ends its
    licence (`quiet_licence_holds`). A dropped stamp costs one alarm; a kept wrong stamp costs a false
    all-clear."""
    out: tuple[dict, dict] = ({}, {})
    if not isinstance(saved, dict):
        return out
    for i, (key, bound) in enumerate((("pull_ok", max_age), ("ended", None))):
        rows = saved.get(key)
        if not isinstance(rows, dict):
            continue
        for name, wall in rows.items():
            mono = _restored_stamp(wall, mono_now, wall_now, bound)
            if mono is not None:
                out[i][name] = mono
    return out


# "CAPTURE STARTED" SAYS WHY. Measured on the capture box from 2026-10-19 to 2026-11-01: 98 "capture
# started" alerts, and 72 of the starts were deploys. The alert said the same words for a deploy, a boot
# and a crash, so the owner could not tell them apart (board #2972). The daemon keeps a record of its own
# run (`RUN_RECORD_NAME`): the boot it ran in, its commit, and its exit code once it stopped. The next
# start compares that record with itself. A run that left no exit code did not reach the end of its
# shutdown: a crash, a kill or a power cut.
RUN_RECORD_NAME = "daemon-run.json"


def run_record(boot_id: str | None, git: str | None, stopped: int | None = None) -> dict:
    """PURE: the record of this run. `stopped` is the exit code, written at the end of the shutdown."""
    return {"boot_id": boot_id, "git": git, "stopped": stopped}


def start_reason(prev, boot_id: str | None, git: str | None) -> str:
    """PURE: why this daemon started, from the previous run's record, as words for the alert."""
    if not isinstance(prev, dict):
        return "the box holds no record of a previous run"
    was_boot, was_git, stopped = prev.get("boot_id"), prev.get("git"), prev.get("stopped")
    if boot_id and isinstance(was_boot, str) and was_boot != boot_id:
        return "the box booted"
    if git and isinstance(was_git, str) and was_git != git:
        return f"a deploy moved the code from {was_git} to {git}"
    if isinstance(stopped, bool) or not isinstance(stopped, int):
        return f"the previous run on {git or 'unknown code'} did not stop cleanly (a crash or a kill)"
    if stopped == 0:
        return f"the previous run stopped cleanly on the same code ({git or 'unknown'})"
    return f"the previous run exited with code {stopped} to ask for a restart"


def powered_off_after_pull(
    last_pull_ok_sec: float | None,
    now: float,
    expiry_sec: float = RING_IDLE_EXPECT_MAX_S,
    stream_began_sec: float | None = None,
) -> bool:
    """Is a non-advertising device in its EXPECTED post-doff power-off, rather than genuinely missing?

    True only when a pull for this device SUCCEEDED and that success is recent. Both halves are
    load-bearing and they fail in opposite directions:

    · **The pull must have SUCCEEDED.** A doff whose pull FAILED leaves data on the ring that we still
      need, so its silence IS something to alert about. Licensing the quiet state on the doff alone
      would suppress exactly the alert that matters — the night we did not collect.

      "SUCCEEDED" names the PRIMARY pull, and nothing else. `capture.py` writes `_LAST_PULL_OK` at
      one site, after that pull returns, and never in an `except` arm. A pull can also return and leave
      data on the device: the ring never appeared, a session gave no reply, or a file came back short.
      Its result then says `data_left`, and the stamp does not move. A follow-on ledger drain that
      the link refuses does not retract the licence: the fragments stay on flash, the hourly poller
      reaches them, and the daemon publishes the refusal as `STATUS["autopull"]["drain"]`. So a
      partial DRAIN is not a partial PULL. This clause once read the two as one object
      (row `2026-11-08-a-partial-drain-keeps-the-power-off-licence-the-contract-withholds`).

    · **It must EXPIRE.** A ring that has not advertised for well past its timer AND past any plausible
      re-wear is no longer explained by the idle timer; it is a flat battery, a ring left in a bag, or a
      radio that died. Without the bound the first quiet night would silence this device permanently,
      which is a worse failure than the false alert it replaces — a false alarm is noise, a false all-
      clear is the absence of the alarm. 8 h is chosen to span a night plus a morning: longer than any
      sleep session, shorter than a day left uncharged.

    `last_pull_ok_sec` is the monotonic time of the last SUCCESSFUL pull for this device, or None if it
    has never had one (never pulled, or every attempt failed) — in which case this is never expected.

    · **The pull must FOLLOW the stream.** `stream_began_sec` is the monotonic start of the stream that
      went silent, or None when no stream is known. A pull before that start collected an earlier
      session, not this one. Measured on the capture box 2026-11-08: the Sense pull completed at 21:10
      and its stream began at 21:19. At about 04:16 the box sent "powered off after a completed pull"
      for a night that no pull had collected."""
    if last_pull_ok_sec is None:
        return False
    if stream_began_sec is not None and last_pull_ok_sec < stream_began_sec:
        return False
    age = now - last_pull_ok_sec
    return 0 <= age < expiry_sec


# A LINK THE BOX ITSELF TOOK IS NOT A DEVICE THAT POWERED ITSELF OFF. Measured over 1 451 286 journal
# lines on the capture box (2026-09-12 to 2026-11-01): 16 of 88 ring `powered off — idle timer` lines and
# 3 of 5 ring `night ended` deliveries landed INSIDE an open stored pull, 1.1 s to 35.2 s after that pull
# started. The ring needs 121.9 s to reach its own timer (`RING_IDLE_TIMER_S`), so the reason those 19
# lines name is impossible. The cause is that a stored pull TAKES the link, the device stops advertising,
# and `powered_off_after_pull` reads only whether a pull succeeded RECENTLY — which one had, on the
# previous cycle. The latch then clears itself as soon as samples flow again, so each pull cycle buys one
# more alert.
#
# ⚠️ ONLY THE PER-DEVICE GATES ARE READ HERE. `gate_state()` also publishes `oxyii_pause` and
# `connect_lock`, and both are GLOBAL: suppressing on either would silence every other device for the
# span of one ring's pull. A false all-clear is worse than the false alarm it replaces — the same
# reasoning `powered_off_after_pull` gives for its own 8 h bound — so the two global gates stay out and
# this predicate answers for ONE device.
#
# IT NEEDS NO EXPIRY, unlike the quiet licence. The hold is bounded by the pull's own timeout and the
# slot is released however the pull ends (`offline_lock.slot`), so the next poll speaks again by itself.
def silence_owner(
    name: str,
    offline_slot: str | None = None,
    paused_addrs: Iterable[str] | None = None,
    addr: str | None = None,
) -> str | None:
    """PURE: the BOX's own reason this device is silent, NAMED, or None when the box is not the cause.

    · `stored-pull` — the box holds the single offline-download slot for this device. `offline_lock.slot`
      is entered with the device's own name, so this is a per-device answer rather than a global one.
    · `offline-op` — this device's address is paused by a Polar offline-recording op (`gate_state()`
      publishes the set as `polar_paused`). Read through `polar_pause_reason`, so this answer is the
      SAME WORD `explained_silence` gives for the same set. It read `charger-pull` until 2026-11-02,
      which named neither the op that holds the device nor the one writer of that set.

    A NAME rather than a boolean, because the log line that replaces a false alert has to say WHICH
    subsystem holds the device. A borrowed reason sends the next reader after the wrong one, which is the
    whole defect this predicate exists to stop."""
    if name and offline_slot is not None and offline_slot == name:
        return "stored-pull"
    return polar_pause_reason(addr, paused_addrs)


# ── THE HOST CLOCK LEFT THE GPS PULSE ──────────────────────────────────────────────────────────────
# The box disciplines its clock to a GPS receiver's pulse (chrony refclock `PPS`, stratum 1). Without the
# pulse chrony falls back to a LAN or internet server, and every night timestamp after that point is only
# as good as the fallback. `docs/VIGIL-GPS-STRATUM1.md` records that the box once fell back to stratum 2
# "without a word"; `host_clock_poller` logged the change and alerted nobody.
#
# ARMED ONLY AFTER THIS RUN SAW THE PULSE. A host without a receiver never alerts, and neither does the
# boot window. Measured on the capture box 2026-11-03 after a reboot: chrony started at 15:14:11, chose a
# LAN server at 15:14:16 and chose PPS at 15:14:58. The daemon's first poll at 15:14:13 read no source.
#
# A GRACE BEFORE THE ALERT. chrony drops a refclock for a few polls when the receiver re-acquires, so a
# short loss is no news. 600 s is five daemon polls at the 120 s default, pre-stated, not fitted.
PPS_REFERENCE = "PPS"
PPS_LOSS_GRACE_SEC = 600.0


def pps_watch_new() -> dict:
    """The state of a watch that has not yet seen the pulse."""
    return {"armed": False, "lost_since": None, "back_at": None, "alerted": False}


def pps_watch_step(
    state: dict, reference: str | None, now: float, grace_sec: float = PPS_LOSS_GRACE_SEC
) -> tuple[dict, str | None, float | None]:
    """PURE: one clock poll → (new state, `"lost"` / `"back"` / None, minutes off the pulse or None).

    `"lost"` is due once an armed watch has been off the pulse for `grace_sec`. `"back"` is due when the
    pulse returns after a delivered loss alert, and it stays due until `pps_watch_sent` records it."""
    s = dict(state)
    if reference == PPS_REFERENCE:
        s["armed"] = True
        if s["alerted"]:
            if s["back_at"] is None:
                s["back_at"] = now
            return s, "back", (s["back_at"] - s["lost_since"]) / 60.0
        s["lost_since"] = None
        return s, None, None
    if not s["armed"]:
        return s, None, None
    s["back_at"] = None
    if s["lost_since"] is None:
        s["lost_since"] = now
    if s["alerted"] or now - s["lost_since"] < grace_sec:
        return s, None, None
    return s, "lost", (now - s["lost_since"]) / 60.0


def pps_watch_sent(state: dict, due: str) -> dict:
    """PURE: the state after the `due` alert was delivered (or alerts are off)."""
    s = dict(state)
    if due == "lost":
        s["alerted"] = True
    else:
        s.update(alerted=False, lost_since=None, back_at=None)
    return s


def pps_alert_text(due: str, minutes: float, stratum, trust) -> tuple[str, str]:
    """PURE: the title and message for a `pps_watch_step` result. Names no server: a fallback reference
    can be a LAN address, and the alert also reaches the board."""
    m = int(round(minutes))
    if due == "lost":
        st = "unknown" if stratum is None else stratum
        return (
            "Tepna: host clock left the GPS pulse",
            f"The host clock has run without the GPS pulse (PPS) for {m} min. "
            f"It now reads stratum {st}, trust {trust or 'unknown'}. "
            "Night timestamps stay consistent with each other. "
            "Absolute time is only as good as the fallback source.",
        )
    return (
        "Tepna: host clock back on the GPS pulse",
        f"The host clock is back on the GPS pulse (PPS) after {m} min without it.",
    )


# ── THE BOX UPDATE KEEPS FAILING ────────────────────────────────────────────────────────────────────
# `tepna-update.sh` counts consecutive failed runs in its FAIL_MARK and names the streak in the journal.
# Nobody reads that journal at night: the 2026-08-04 streak ran 9.3 h unseen. The script calls
# `update_streak_main` from its EXIT trap at the SECOND failure in a row, and once more when a run
# succeeds after that alert. One failure is a blip and stays in the journal only.
def update_streak_text(due: str, n: int, first_epoch: int, now: float) -> tuple[str, str]:
    """PURE: the title and message for a failing (`"lost"`) or recovered (`"back"`) update streak.
    `first_epoch` 0 means the streak start is not known (the marker was already cleared), and so does a
    start past the range of the clock. A clock that
    stepped back past the start leaves the span unknown too: absence, never a 0 h 0 m span."""
    el = int(now) - int(first_epoch)
    # A START PAST THE RANGE OF THE CLOCK IS NOT KNOWN. `localtime` raised OverflowError on it, out of
    # `update_streak_main`, whose caller reads an exit code that the docstring does not list.
    since = None
    if first_epoch > 0:
        try:
            since = _time.strftime("%Y-%m-%d %H:%M", _time.localtime(first_epoch))
        except (OverflowError, OSError, ValueError):
            since = None
    known = n > 0 and since is not None and el >= 0
    span = f"{el // 3600}h{(el % 3600) // 60}m" if known else "span unknown"
    if due == "lost":
        since = since or "unknown"
        return (
            "Tepna: box update failing",
            f"The box update has failed {n} runs in a row, first at {since} ({span}). "
            "The daemon can run stale code until it recovers. Read journalctl -u tepna-update.",
        )
    if known:
        return "Tepna: box update recovered", f"The box update ran clean after {n} failed runs over {span}."
    return "Tepna: box update recovered", "The box update ran clean after a failing streak."


def _config_notifier(path: str, what: str, _post=None) -> "Notifier | int":
    """The notifier that the config at `path` describes, for a run of this file from a script.

    An absent file and an empty document describe one that is off. An `int` is the exit code of a
    refusal: 3, the config is there and either the document or its `alerts` block does not read as a
    mapping. `what` names the caller in the log."""
    try:
        import yaml

        # Bytes in: YAML detects the encoding itself, so the host locale cannot change the read.
        with open(path, "rb") as fh:
            cfg = yaml.safe_load(fh)
    except FileNotFoundError:
        cfg = None  # no config file at all IS the configuration: this box runs no alerting
    except Exception as exc:
        # The file is there and it does not read. Whether it configured an alert is UNKNOWN, so this
        # never answers "alerts off". It names the reason and refuses, which leaves the caller's latch
        # clear and retries on the next run.
        _log.warning("alerts: the %s config at %s does not read: %s", what, path, exc)
        return 3
    if cfg is not None and not isinstance(cfg, dict):
        # A document that is not a mapping carries no alerts block it could have carried, so the alert
        # state is unknown here too. Only an absent file and an empty document mean "none configured".
        _log.warning("alerts: the %s config at %s holds %s, not a mapping", what, path, type(cfg).__name__)
        return 3
    raw = cfg.get("alerts") if cfg else None
    if raw is not None and not isinstance(raw, dict):
        # 🔴 THE NESTED BLOCK REPEATS THE HAZARD THE DOCUMENT-LEVEL CHECK ABOVE ANSWERS. Row
        # `2026-11-08-update-streak-raises-on-a-nested-non-mapping-alerts-block`. `alerts: "on"` parses
        # as a mapping document, so the check above passes it, and the old `or {}` then handed a
        # truthy string to `.get` and raised `AttributeError` out of this function. A falsy
        # non-mapping such as `alerts: []` took the other half of the same defect: `or {}` read a
        # malformed block as "no alerting configured" and returned 0, which the caller LATCHES.
        #
        # Neither reading is available. A block that is not a mapping carries no `enabled` and no
        # `webhook_url`, so whether this box alerts is UNKNOWN, never off (§∅). It refuses with the
        # same exit 3 the document-level case uses, and the next run retries.
        _log.warning(
            "alerts: the %s config at %s holds an alerts block of %s, not a mapping",
            what,
            path,
            type(raw).__name__,
        )
        return 3
    acfg = raw or {}
    return Notifier(acfg.get("webhook_url"), bool(acfg.get("enabled")), _post=_post)


def update_streak_main(argv: list[str], _post=None, now: float | None = None) -> int:
    """`python alerts.py update-streak <config.yaml> lost|back <n> <first-epoch>`.

    Exit 0 when the alert was delivered or no alerting is configured, 3 when the config is there and
    either the document or its `alerts` block does not read as a mapping, 5 when a configured send
    failed, 2 on bad arguments. The caller latches on 0 only, so every refusal retries on the next
    run."""
    import asyncio

    if len(argv) != 5 or argv[0] != "update-streak" or argv[2] not in ("lost", "back"):
        _log.warning("alerts: usage: update-streak <config> lost|back <n> <first-epoch>")
        return 2
    try:
        n, first = int(argv[3]), int(argv[4])
    except ValueError:
        _log.warning("alerts: update-streak needs integer <n> and <first-epoch>")
        return 2
    notifier = _config_notifier(argv[1], "update-streak", _post)
    if isinstance(notifier, int):
        return notifier
    if not notifier.enabled:
        return 0
    title, msg = update_streak_text(argv[2], n, first, _time.time() if now is None else now)
    return 0 if asyncio.run(notifier.send(title, msg)) else 5


# ── PACKAGES OF THE BOX BELOW THEIR FLOOR (board #25616, #25641) ───────────────────────────────────
# `tepna-update.sh` merges code and installs no package. `devfloors.py --runtime` makes the comparison;
# the script sends this one alert for each set of packages and floors, and keeps the latch.
def package_floors_text(detail: str) -> tuple[str, str]:
    """PURE: the title and message for a venv that is below a declared floor."""
    return (
        "Tepna: packages below their floor",
        f"The box runs packages that requirements.txt does not accept: {detail}. "
        "The box update installs no package. Read journalctl -u tepna-update for the install command.",
    )


def package_floors_main(argv: list[str], _post=None) -> int:
    """`python alerts.py package-floors <config.yaml> <detail>`.

    Exit 0 ONLY when the alert was delivered, 4 when no alerting is configured, 3 when the config does
    not read, 5 when a configured send failed, 2 on bad arguments. The state lasts until somebody
    installs the packages, so "nobody was told" gets its own code and the caller does not latch on it."""
    import asyncio

    if len(argv) != 3 or argv[0] != "package-floors" or not argv[2].strip():
        _log.warning("alerts: usage: package-floors <config> <detail>")
        return 2
    notifier = _config_notifier(argv[1], "package-floors", _post)
    if isinstance(notifier, int):
        return notifier
    if not notifier.enabled:
        return 4
    title, msg = package_floors_text(argv[2])
    return 0 if asyncio.run(notifier.send(title, msg)) else 5


def script_main(argv: list[str], _post=None) -> int:
    """The entry of a script: `package-floors …` or `update-streak …`."""
    if argv[:1] == ["package-floors"]:
        return package_floors_main(argv, _post)
    return update_streak_main(argv, _post)


if __name__ == "__main__":  # pragma: no cover - exercised via script_main(argv)
    import sys as _sys

    logging.basicConfig(level=logging.WARNING)
    _sys.exit(script_main(_sys.argv[1:]))
