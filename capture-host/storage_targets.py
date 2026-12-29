# tepna-capture — storage_targets.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# WHERE A FINISHED NIGHT GOES, AND WHEN.
#
# The box writes ~350 MB/night and the M900's SSD is small, so the nights have to leave. This module
# owns the OFFLOAD TARGET: which server, which protocol, and at what time. `nightarchive` still does the
# copying for local/mounted destinations; this adds the remote ones and the schedule.
#
# ── THE PRIVILEGE LINE (why the protocols are split into two kinds) ────────────────────────────────
# capture.py runs UNPRIVILEGED. That is measured, not assumed: on 2026-07-24 its recovery ladder's
# `hciconfig reset` returned exit 1 with CapEff: 0. iSCSI, NFS, NVMe-oF and SMB are KERNEL MOUNTS — they
# need root (or a pre-authorised fstab/systemd unit). A daemon that offered to "connect" them would be
# promising something it cannot deliver, and this suite's whole failure mode is a green pill over work
# that never happened. So:
#
#   kind="mount"     iSCSI · NFS · NVMe-oF · SMB
#       The OPERATOR installs a systemd .mount unit ONCE, as root. Vigil generates the exact unit text
#       (`mount_unit()`) so that is a copy-paste, then treats the mountpoint like any local dest — and
#       VERIFIES it with os.path.ismount(), not os.path.isdir(). That distinction is the point: an
#       unmounted mountpoint is a present, empty, writable directory on the BOOT disk, so `isdir` says
#       yes and ~350 MB/night quietly lands on the wrong filesystem while the operator believes it is
#       on the NAS. `ismount` is the only check that can tell those apart.
#
#   kind="transfer"  rsync-over-SSH · WebDAV · FTP
#       Userspace. Vigil runs these itself. rsync is implemented here because it is the right tool for
#       mirroring a night directory (incremental, resumable, verifiable) and needs no password.
#
# ── SECRETS NEVER ENTER THIS FILE, config.yaml, OR THE WEB UI ──────────────────────────────────────
# No password field exists, by construction, and `validate()` REJECTS one if a client sends it. The
# monitor is LAN-reachable through Caddy and config.yaml is world-readable on the box; a typed SMB or
# FTP password would be at rest in plaintext in both. Authentication is by reference instead:
#   • rsync  — an SSH private key path (`identity`), operator-installed, mode 600.
#   • SMB    — a root-owned credentials file path, named in the generated unit's `credentials=` option.
# Vigil stores the PATH, never the secret, and never returns a secret over the API.
from __future__ import annotations

import asyncio
from typing import Any
import proc_util
import concurrent.futures
import datetime as _dt
import os
import re
import shlex
import threading

# protocol -> (kind, label, default_port, transport-hint)
PROTOCOLS: dict[str, tuple[str, str, int | None, str]] = {
    "rsync": ("transfer", "Rsync over SSH", 22, "rsync+ssh"),
    "nfs": ("mount", "UNIX (NFS) Share", 2049, "nfs4"),
    "smb": ("mount", "Windows (SMB) Share", 445, "cifs"),
    "iscsi": ("mount", "Block (iSCSI) Target", 3260, "iscsi"),
    "nvmeof": ("mount", "NVMe-oF Subsystem", 4420, "nvme-tcp"),
    "webdav": ("transfer", "WebShare (WebDAV)", 443, "davs"),
    "ftp": ("transfer", "FTP", 21, "ftp"),
    "local": ("mount", "Local path / USB disk", None, "none"),
}

# Anything that is not one of these is a secret or an unknown key, and is refused rather than stored.
_ALLOWED_KEYS = {
    "protocol",
    "host",
    "port",
    "share",
    "mountpoint",
    "user",
    "identity",
    "credentials_file",
    "options",
    "enabled",
    "verify",
    # `validate` writes `kind` into its own output and the web handler stores that output, so the stored
    # form of a target holds this key. `validate` never READS it: the value comes from the protocol on
    # each pass, and a stored value that disagrees is replaced. Without the key here the second pass
    # (the archive poller at its start) refused each target that the web handler had saved.
    "kind",
}
_SECRET_KEYS = {"password", "pass", "passwd", "secret", "token", "key", "psk", "chap_secret"}

# A host must be a bare hostname / IPv4 / IPv6-in-brackets. The leading-dash rejection is not cosmetic:
# these values become ARGV for rsync, and `-e something` in the host slot would be read as an OPTION.
_HOST_RE = re.compile(r"^(?:\[[0-9A-Fa-f:]+\]|[A-Za-z0-9]([A-Za-z0-9._-]{0,253}[A-Za-z0-9])?)$")
_USER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.-]{0,31}$")
_TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")

# WHERE A MOUNTPOINT MAY LIVE. Not cosmetic: the mountpoint becomes `archive.dest`, and the mirror then
# creates directories and writes ~350 MB/night into it. `/api/storage` is token-gated only when
# `web.token` is configured — the documented default is a trusted home LAN with no token — so an
# unconstrained absolute path would let anyone who can reach the monitor aim the night mirror at /etc,
# /boot, or a home directory. "Absolute and free of '..'" was never a location check.
#
# These are the conventional mount roots plus the box's own storage; a target outside them is refused
# with a message naming the allowed set rather than silently rewritten.
MOUNT_ROOTS = ("/srv", "/mnt", "/media", "/opt/tepna", "/var/lib/tepna")


def _under_allowed_root(p: str) -> bool:
    """True when `p` RESOLVES inside one of MOUNT_ROOTS.

    `realpath` + `commonpath`, not `startswith`. Two distinct reasons, both real:
      • A bare prefix test accepts `/srvmalicious` as living under `/srv`; `commonpath` compares whole
        path components, so it cannot.
      • `normpath` is textual — it never follows a symlink. A mountpoint like `/srv/tepna/archive`
        where `archive` (or any parent) is a symlink to `/etc` passes a textual check and then gets
        written to. `realpath` resolves the link first, so containment is judged on the path the
        filesystem will actually use.
    Non-existent paths are fine: realpath still normalises them and resolves any existing parents."""
    try:
        n = os.path.realpath(p)
    except (OSError, ValueError):
        return False
    for r in MOUNT_ROOTS:
        try:
            rr = os.path.realpath(r)
            if os.path.commonpath([n, rr]) == rr:
                return True
        except (OSError, ValueError):
            continue  # commonpath raises on a relative-vs-absolute mix; that is simply no match
    return False


class StorageError(ValueError):
    """A target the box refuses to store — bad protocol/host/path, or a secret it will not hold."""


def describe() -> list[dict]:
    """The protocol catalogue for the UI. `kind` drives what the card asks for and what it promises:
    a mount target collects a MOUNTPOINT and yields a unit to install; a transfer target collects a
    remote path and is run by the daemon itself."""
    # `privileged` is "needs a one-time root step", NOT simply "kind == mount": a local path or USB
    # disk is a plain directory and needs nothing. Labelling it ROOT STEP would train the operator to
    # ignore the badge on the four protocols where it is real.
    return [
        {
            "protocol": p,
            "kind": k,
            "label": lbl,
            "default_port": port,
            "transport": tr,
            "privileged": k == "mount" and p != "local",
        }
        for p, (k, lbl, port, tr) in PROTOCOLS.items()
    ]


# WHAT A PATH MAY CONTAIN. Shape alone (absolute, no `..`) is not enough, because these strings do not
# stay data — three different sinks consume them:
#   • a systemd .mount BODY (`Where=`, `What=`), where a newline appends directives of the client's
#     choosing to a file the operator installs into /etc/systemd/system;
#   • the unit FILENAME, which lands in a `sudo tee …` line the operator pastes into a root shell;
#   • the comma-separated cifs option list, where `credentials=/srv/c,uid=0` mounts the share as root.
# `/api/storage` is token-gated only when web.token is set, and the documented default is a trusted LAN
# with no token — so "anyone who can reach the monitor" writes these. Deliberately narrow: a comma, a
# space, a newline and every shell metacharacter are out. Real mountpoints and key paths on this box
# are /srv/tepna/archive-shaped, so nothing legitimate is lost, and the error says what is allowed.
_PATH_OK = re.compile(r"^[A-Za-z0-9_./@%+:~-]+$")
# Share names: an SMB share may carry a `$` (hidden shares), an IQN/NQN needs `.`, `:` and `-`.
_SHARE_OK = re.compile(r"^[A-Za-z0-9_.$@%+:~-]+$")


def _abs_path(v: object, field: str) -> str:
    # `v: object`, not `str`: this function EXISTS to reject non-str input — see the
    # `isinstance(v, str)` check on the next line, which raises StorageError. Declaring `str`
    # made the parameter describe the post-validation type rather than what callers may pass,
    # so every real (validating) call read as an error.
    if not isinstance(v, str) or not v.strip():
        raise StorageError(f"{field} is required")
    v = v.strip()
    if not v.startswith("/"):
        raise StorageError(f"{field} must be an absolute path (got {v!r})")
    if ".." in v.split("/"):
        raise StorageError(f"{field} must not contain '..'")
    if not _PATH_OK.fullmatch(v):
        raise StorageError(
            f"{field} may only contain [A-Za-z0-9_./@%+:~-] — refusing {v!r}. This value is written "
            f"into a systemd unit and into a command you are asked to run as root, so a newline, a "
            f"comma or a shell metacharacter in it is not a path, it is an injection."
        )
    return v.rstrip("/") or "/"


def _share_name(v, field: str) -> str:
    """A share / IQN / NQN. Same reasoning as _PATH_OK — it reaches `What=` in the generated unit."""
    s = str(v or "").strip().strip("/")
    if not s:
        raise StorageError(f"{field} is required")
    if not _SHARE_OK.fullmatch(s):
        raise StorageError(
            f"{field} may only contain [A-Za-z0-9_.$@%+:~-] — refusing {s!r}. It is interpolated into "
            f"a systemd unit, so a newline in it appends directives of the caller's choosing."
        )
    return s


def validate(t: dict) -> dict:
    """Normalise + validate one target. Raises StorageError with a message meant for the operator.

    Refuses a secret outright rather than storing it (see the module header).

    ITS OWN OUTPUT IS VALID INPUT, and a second pass returns the same target. `kind` is accepted for
    that reason only: the value in the output is the one the protocol gives, never the one that came in."""
    if not isinstance(t, dict):
        raise StorageError("target must be an object")
    for k in t:
        if k.lower() in _SECRET_KEYS:
            raise StorageError(
                f"'{k}' is not accepted: Vigil never stores a password. Use an SSH key (rsync) or a "
                f"root-owned credentials file (SMB) and give its PATH instead."
            )
        if k not in _ALLOWED_KEYS:
            raise StorageError(f"unknown field '{k}'")

    proto = str(t.get("protocol") or "").lower()
    if proto not in PROTOCOLS:
        raise StorageError(f"unknown protocol {proto!r} — one of {', '.join(sorted(PROTOCOLS))}")
    kind, _label, default_port, _tr = PROTOCOLS[proto]
    out: dict = {"protocol": proto, "kind": kind, "enabled": bool(t.get("enabled", True))}

    if proto != "local":
        host = str(t.get("host") or "").strip()
        if not _HOST_RE.fullmatch(host):
            raise StorageError(f"invalid host {host!r} — a hostname, IPv4, or [IPv6]")
        out["host"] = host
        # `Any`, because it comes out of parsed config: the `except (TypeError, ValueError)` below is
        # what handles a None or a non-number, and it already names the refusal.
        port: Any = t.get("port", default_port)
        try:
            port = int(port)
        except (TypeError, ValueError):
            raise StorageError("port must be a number")
        if not (1 <= port <= 65535):
            raise StorageError("port must be 1-65535")
        out["port"] = port

    user = t.get("user")
    if user not in (None, ""):
        user = str(user).strip()
        if not _USER_RE.fullmatch(user):
            raise StorageError(f"invalid user {user!r}")
        out["user"] = user

    if kind == "mount":
        out["mountpoint"] = _abs_path(t.get("mountpoint"), "mountpoint")
        if not _under_allowed_root(out["mountpoint"]):
            raise StorageError(
                f"mountpoint must live under one of {', '.join(MOUNT_ROOTS)} — refusing "
                f"{out['mountpoint']!r}. This path is written to (~350 MB/night), so it is constrained "
                f"to the conventional mount roots rather than anywhere on the filesystem."
            )
        if proto in ("nfs", "smb"):
            out["share"] = (
                _abs_path(t.get("share"), "share") if proto == "nfs" else _share_name(t.get("share"), "share")
            )
        elif proto in ("iscsi", "nvmeof"):
            # The IQN/NQN identifies the target; the block device it exposes still has to be formatted
            # and mounted by the operator, which is exactly why this kind is unit-generated, not driven.
            out["share"] = _share_name(t.get("share"), "target IQN/NQN")
    else:
        out["share"] = (
            _abs_path(t.get("share"), "remote path") if proto == "rsync" else _share_name(t.get("share"), "remote path")
        )

    ident = t.get("identity")
    if ident not in (None, ""):
        out["identity"] = _abs_path(ident, "identity (SSH key path)")
    cred = t.get("credentials_file")
    if cred not in (None, ""):
        out["credentials_file"] = _abs_path(cred, "credentials_file")

    opts = t.get("options")
    if opts not in (None, ""):
        opts = str(opts).strip()
        # Mount options land in a generated unit file; a newline would let a client append arbitrary
        # unit directives. Keep it to a single conservative line.
        if not re.fullmatch(r"[A-Za-z0-9_,=./:@%-]{0,256}", opts):
            raise StorageError("options may only contain [A-Za-z0-9_,=./:@%-]")
        out["options"] = opts

    out["verify"] = bool(t.get("verify", True))
    return out


def validate_schedule(s: dict | None) -> dict:
    """`{mode: 'after_settle'}` or `{mode: 'daily', at: 'HH:MM'}`.

    CLOCK CONTRACT: `at` is LOCAL CIVIL time, matched against the same naive host clock the capture
    filenames use. There is no timezone field on purpose — the box stamps recordings in local civil
    time, so an offload window in any other frame would be a second, disagreeing clock."""
    s = s or {}
    mode = str(s.get("mode") or "after_settle").lower()
    if mode not in ("after_settle", "daily"):
        raise StorageError("schedule.mode must be 'after_settle' or 'daily'")
    # `window_min` below is an int, so the dict is not str-valued — inferred from its first key it
    # would be, and the int assignment then reads as a type error rather than as the schema it is.
    out: dict[str, str | int] = {"mode": mode}
    if mode == "daily":
        at = str(s.get("at") or "").strip()
        if not _TIME_RE.fullmatch(at):
            raise StorageError("schedule.at must be HH:MM (24h, local time)")
        out["at"] = at
        try:
            w = int(s.get("window_min", 120))
        except (TypeError, ValueError):
            raise StorageError("schedule.window_min must be a number")
        if not (5 <= w <= 1440):
            raise StorageError("schedule.window_min must be 5-1440")
        out["window_min"] = w
    return out


def due(schedule: dict, now: _dt.datetime, last_run: _dt.datetime | None) -> bool:
    """Should an offload run right now?

    `after_settle` — always eligible; the archive poller's own settle check is the real gate.
    `daily` — inside [at, at+window_min) and not already run since that window opened. Anchoring on the
    WINDOW OPENING (rather than "≥24 h since last run") means a box that was asleep or restarted at the
    wrong moment still offloads today instead of drifting a little later every day.

    THE WINDOW WRAPS MIDNIGHT, and it did not. `validate_schedule` accepts any `at` and a `window_min`
    up to 1440, so `[at, at+window_min)` crosses 00:00 for every evening schedule — and an `opened`
    built on TODAY's date put `now` BEFORE the opening for the whole post-midnight half, which this
    function read as "not yet due" and dropped. A 23:00 window ran for one hour instead of two; a
    1440-minute window ran as `[at, 24:00)`. `cpap_harvest.due_now` carries the fix for this exact
    shape with its own audit citation (CAPTURE-HOST-DEEP-AUDIT §E4) and this one never got it. Every
    test here picked 09:00 or 03:30, which cannot wrap, so nothing observed the clip."""
    if schedule.get("mode") != "daily":
        return True
    hh, mm = (int(x) for x in schedule["at"].split(":"))
    opened = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if now < opened:
        # Before `at` on the clock face, so the most recent opening was YESTERDAY's. The far-edge test
        # below still closes the window, which is what keeps a non-wrapping schedule unchanged: at
        # 08:59 under a 09:00 window the previous opening is 23 h 59 min old and fails it.
        opened -= _dt.timedelta(days=1)
    if (now - opened).total_seconds() >= schedule.get("window_min", 120) * 60:
        return False
    return last_run is None or last_run < opened


# WHAT `dest_status` LOOKED AT, in the words a caller can hand to a person. Neither criterion reads or
# writes one byte, so NEITHER CAN SAY A TARGET IS WRITABLE: a read-only remount, a full filesystem and a
# directory owned by another user all pass both. `test_target` reported "mounted and writable" off these
# checks until 2026-11-29 (row `2026-11-28-test-target-claims-writable-without-a-write-probe`).
CHECK_ISDIR = "exists as a directory"
CHECK_ISMOUNT = "has a filesystem mounted on it"
CHECK_ROOT = "is under an allowed mount root"


def _mounts(target: dict) -> bool:
    """Is this a mount-kind target? THE PROTOCOL DECIDES, as in `validate`; a stored `kind` is not read."""
    proto = target.get("protocol")
    return proto in PROTOCOLS and PROTOCOLS[proto][0] == "mount"


def push_refusal(target: dict) -> str | None:
    """Why `push_night` cannot send to this target, or None for the one protocol it sends (rsync)."""
    proto = target.get("protocol")
    if proto == "rsync":
        return None
    if not proto:
        return "no protocol is configured"
    return f"{proto} transfer is not implemented on the box yet — configure it as a mount target, or use rsync"


def dest_status(target: dict) -> dict:
    """Is this target ready to receive a night RIGHT NOW?

    For a mount target the answer is `os.path.ismount`, NOT `os.path.isdir`. An unmounted mountpoint is
    a perfectly good empty directory on the boot disk: `isdir` returns True, the mirror "succeeds", and
    350 MB/night lands on the wrong filesystem while the operator believes it is on the NAS. `local` is
    the one mount-kind exception — it is a plain directory by definition, so isdir is the right test.

    `checked` NAMES THE CRITERION THIS CALL APPLIED, for a caller that reports the answer to a person,
    and it is `None` wherever no filesystem call ran at all — the mountpoint that never cleared the root
    guard, and a transfer target. An rsync target is ready here and `test_target` probes it; each other
    transfer target is not ready, with the reason `push_night` gives when it refuses. Absence of a measurement is
    null here and never a reassuring string (CLAUDE.md §∅). It names the TEST, not the outcome, so an
    unmounted mountpoint still reports the criterion it failed."""
    # A stored `kind` is not read: an NFS target that said `kind: transfer` got "ready" here with no
    # look at its mountpoint.
    if _mounts(target):
        mp = target.get("mountpoint") or ""
        # SELF-DEFENDING, not caller-trusting. `validate()` already constrains the mountpoint, but this
        # function takes a plain dict and nothing stops a future caller handing it one that never went
        # through validation — which is exactly what CodeQL's py/path-injection flow reported. Re-check
        # here so the guarantee lives with the filesystem access instead of in another function's
        # discipline; it is the same lesson as diskguard.active_nights failing open on an unreadable
        # night (VIGIL-HARDENING-II §1.2). Cheap: two string ops before a stat.
        if not (mp and _under_allowed_root(mp)):
            return {
                "ready": False,
                "path": mp,
                "checked": None,  # the root guard refused before any stat — nothing was examined
                "reason": (
                    f"{mp!r} is not under an allowed mount root ({', '.join(MOUNT_ROOTS)})"
                    if mp
                    else "no mountpoint configured"
                ),
            }
        if target.get("protocol") == "local":
            # `mp` was already validated by the mount-branch guard above (line 337):
            # we are inside `if _mounts(target)` and past the early return, so
            # `mp` is truthy and under an allowed root. No re-validation needed.
            ok = os.path.isdir(mp)
            return {
                "ready": ok,
                "path": mp,
                "checked": CHECK_ISDIR,
                "reason": None if ok else f"{mp} does not exist",
            }
        exists = bool(mp) and os.path.isdir(mp)
        mounted = bool(mp) and os.path.ismount(mp)
        if mounted:
            return {"ready": True, "path": mp, "checked": CHECK_ISMOUNT, "reason": None}
        return {
            "ready": False,
            "path": mp,
            "checked": CHECK_ISMOUNT,
            "reason": (
                f"{mp} exists but nothing is mounted there — install the generated unit and start it, or "
                f"nights would be written to the boot disk"
                if exists
                else f"{mp} does not exist — create it and install the generated mount unit"
            ),
        }
    # A target that `push_night` refuses is NOT READY, and the reason is the refusal. "Ready" for a
    # protocol with no sender, for an unknown protocol or for an empty target was a promise with nothing
    # behind it. An rsync target is probed by test_target(), not by a filesystem check.
    return {"ready": push_refusal(target) is None, "path": None, "checked": None, "reason": push_refusal(target)}


def mount_target_of(acfg: object) -> dict | None:
    """The `target` of an archive section when its PROTOCOL is of the mount kind, else None.

    The answer comes from the protocol and never from a stored `kind`, so a section that a person wrote
    and a section that the web handler stored get one answer. The copy that comes back holds the derived
    `kind` and the protocol in lower case, which is the form `dest_status` reads."""
    t = acfg.get("target") if isinstance(acfg, dict) else None
    if not isinstance(t, dict):
        return None
    proto = str(t.get("protocol")).lower()
    if proto not in PROTOCOLS or PROTOCOLS[proto][0] != "mount":
        return None
    return {**t, "protocol": proto, "kind": "mount"}


#: How long the monitor waits for a share. A mounted NAS answers in milliseconds.
DEST_ANSWER_S = 5.0
#: The newest `dest_status` call of each target. A dead share holds its thread for ever, so a target gets
#: no second thread while the first one is still open.
_open_calls: dict[str, concurrent.futures.Future] = {}


def _open_call(target: dict) -> concurrent.futures.Future:
    """The running `dest_status` call of this target, or a new one on its own daemon thread.

    Not `asyncio.to_thread`: its pool is shared, and a few dead calls there would stop each other user of
    it. The pool also waits for its threads at the exit of the process; a daemon thread does not."""
    key = repr((target.get("kind"), target.get("protocol"), target.get("mountpoint")))
    call = _open_calls.get(key)
    if call is not None and not call.done():
        return call
    call = concurrent.futures.Future()
    # Running from the start: a waiter that gives up cancels its future, and that must not cancel this one.
    call.set_running_or_notify_cancel()

    def _ask() -> None:
        try:
            call.set_result(dest_status(target))
        except BaseException as e:  # noqa: BLE001 — handed to the waiter, who raises it
            call.set_exception(e)

    threading.Thread(target=_ask, name="dest-status", daemon=True).start()
    _open_calls[key] = call
    return call


async def dest_status_in_time(target: dict, limit_s: float | None = None) -> dict:
    """`dest_status` off the event loop, with a limit.

    `os.path.ismount` on a share whose server is gone does not return. It ran on the loop of the daemon,
    so an open Storage page stopped each capture. After the limit `ready` is None: nobody measured it."""
    limit = DEST_ANSWER_S if limit_s is None else limit_s
    try:
        return await asyncio.wait_for(asyncio.wrap_future(_open_call(target)), limit)
    except asyncio.TimeoutError:
        return {
            "ready": None,
            "path": target.get("mountpoint"),
            "checked": None,
            "reason": f"the share did not answer in {limit:g} s",
        }


_UNIT_PLAIN = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789:_.")


def unit_escape_path(path: str) -> str:
    """`systemd-escape --path` for an absolute path: the unit file name of its `.mount`, less the suffix.

    The rule of systemd.unit(5): drop the `/` at each end and each empty or `.` part, write `/` as
    `-`, and write each byte outside `[A-Za-z0-9:_.]` as a backslash, `x` and two hex digits. A `.` that would start the name is
    escaped too. The root is `-`. `mount_unit` escaped only `-` and `/`, so a mountpoint with `+`, `@`,
    `~` or `%` (all four pass `_PATH_OK`) got a file name that systemd ignores (board #23197 S1)."""
    parts = [p for p in path.split("/") if p and p != "."]
    if not parts:
        return "-"
    name = "-".join("".join(chr(b) if chr(b) in _UNIT_PLAIN else f"\\x{b:02x}" for b in p.encode()) for p in parts)
    return "\\x2e" + name[1:] if name.startswith(".") else name


def _unit_value(v: str) -> str:
    """A value for the unit body. `%` starts a specifier there (`%h`, `%i`), so a literal one is `%%`."""
    return v.replace("%", "%%")


# A mount option list that names its credentials file. `mount.cifs` takes `cred=` for `credentials=`.
_CRED_OPT = re.compile(r"(?:^|,)cred(?:entials)?=")


def mount_unit(target: dict) -> dict:
    """The systemd .mount unit the OPERATOR installs once, as root. Returned as text for copy-paste —
    Vigil never writes into /etc and never runs `mount` (see the module header on privilege).

    Naming follows systemd's rule: the unit filename IS the escaped mountpoint, so /srv/tepna/archive
    becomes srv-tepna-archive.mount. Anything else is silently ignored by systemd.

    IT DEFENDS ITS OWN OUTPUT, NOT THE CALLER'S GOOD INTENTIONS (CAPTURE-HOST-DEEP-AUDIT §C6).
    Commit f27a586 added exactly this re-checking to `dest_status()` — "dest_status defends its own
    filesystem access, not the caller's … nothing stops a future caller handing it one that never went
    through validation" — and this function, three below, was the same caller-trusting consumer and a
    MORE dangerous one: its output is a command the operator pastes AS ROOT and the unit body
    interpolates `Where={mp}` raw. Unvalidated it emitted a paste-as-root .mount unit for
    `/etc/systemd/system` (HTTP 200), and raised a bare KeyError → 500 on a target with no mountpoint.

    The reachable trigger is an UPGRADE, not a hand-edited config: `validate()` gained its charset check
    only in 46a43f7 (2026-07-26 09:21), so a target persisted before that commit is already sitting in
    config.yaml and flows straight through."""
    # `validate` FIRST, on whatever came in. This function re-checked the mountpoint, the host and the
    # share by itself, and read the port, the options and the credentials path raw. A stored port of
    # `3260; touch /tmp/x #` reached the iscsiadm step, and a newline in the options added a section to
    # the unit. One checker for each field, and it is the one that the save path uses.
    target = validate(target)
    proto = target["protocol"]
    if target["kind"] != "mount":
        raise StorageError("only a mount-kind target has a mount unit")
    if proto == "local":
        raise StorageError("a local path needs no mount unit")
    mp, host, share = target["mountpoint"], target["host"], target["share"]
    unit_name = unit_escape_path(mp) + ".mount"
    opts = target.get("options") or ""
    cred = target.get("credentials_file")

    if proto == "nfs":
        what, ftype = f"{host}:{share}", "nfs4"
        default_opts = "_netdev,noatime,soft,timeo=100"
    elif proto == "smb":
        what, ftype = f"//{host}/{share}", "cifs"
        default_opts = "_netdev,noatime,vers=3.1.1,uid=tepna,gid=tepna,file_mode=0644,dir_mode=0755"
        if cred:
            default_opts += f",credentials={cred}"
            # The target's own options replace the defaults, and the credentials file is not a default:
            # the operator gave it in its own field. Without this line the unit mounted with no account.
            if opts and not _CRED_OPT.search(opts):
                opts += f",credentials={cred}"
        else:
            default_opts += ",guest"
    else:
        # iSCSI / NVMe-oF expose a BLOCK DEVICE. Logging in and formatting it is a one-time operator
        # act; only the resulting filesystem is mountable, so the unit is emitted against a stable
        # /dev/disk/by-uuid path the operator fills in — inventing a device node here would be a guess.
        what, ftype = "/dev/disk/by-uuid/REPLACE-WITH-UUID", "ext4"
        default_opts = "_netdev,noatime"
    body = (
        f"[Unit]\nDescription=Tepna archive target ({PROTOCOLS[proto][1]})\n"
        f"After=network-online.target\nWants=network-online.target\n\n"
        f"[Mount]\nWhat={_unit_value(what)}\nWhere={_unit_value(mp)}\nType={ftype}\n"
        f"Options={_unit_value(opts or default_opts)}\n\n[Install]\nWantedBy=multi-user.target\n"
    )
    steps = [
        f"sudo mkdir -p {shlex.quote(mp)}",
        # QUOTED like the steps around it. This one was not, so a metacharacter in the
        # mountpoint reached a command the operator pastes into a root shell. The charset
        # check in _abs_path now stops it upstream too; both, because either alone is one
        # edit away from being the only one.
        f"sudo tee /etc/systemd/system/{shlex.quote(unit_name)} > /dev/null  # paste the unit below",
        "sudo systemctl daemon-reload",
        f"sudo systemctl enable --now {shlex.quote(unit_name)}",
    ]
    if proto == "iscsi":
        steps.insert(
            0,
            f"sudo iscsiadm -m discovery -t st -p {host}:{target['port']} && "
            f"sudo iscsiadm -m node -T {shlex.quote(share)} --login",
        )
    elif proto == "nvmeof":
        steps.insert(0, f"sudo nvme connect -t tcp -a {host} -s {target['port']} -n {shlex.quote(share)}")
    return {"unit_name": unit_name, "unit": body, "steps": steps}


# `nightarchive`'s own push stamp. The archive writes it INSIDE the night directory, AFTER the dry-run
# that verified the remote (`capture.py`, `_archive_transfer`), so it is the one file the remote cannot
# hold — and it is bookkeeping, never capture data. Every rsync this module builds therefore excludes
# it. Until 2026-11-29 none of them did, and the consequence was the whole retention gate: the dry-run
# in `confirm_night` listed the marker as still to send, `_pending_items` kept that line, and the gate
# read every night the box had ALREADY mirrored as unconfirmed. The box held 4 nights for that reason
# on 2026-11-29 — every night past its 60-night policy — and reported them as never mirrored, which is
# the ∅ shape: "I cannot confirm it" printed as "no copy exists". Residue row
# `2026-11-29-the-archive-marker-makes-its-own-night-unconfirmable`.
#
# ⚠️ The name is a COPY of `nightarchive._MARKER`, kept here so this module needs no import of the
# archive's dependency chain. `tests/test_transfer_gate.py` pins the two equal — never move one alone.
_ARCHIVE_MARKER = ".archived"


# WHAT A PUSH OF THE SEAL OUTBOX MAY CARRY — a list of what goes, never of what stays. The outbox also holds
# the patient card, and the card carries the key that opens every seal beside it. A list of exclusions
# would send the next secret somebody puts there. It leaves a half-written `.part` behind as well.
SEAL_FILES = ("*.tepna", "*.tepna.verdict.json", "*.tepna.anchor.json")


def rsync_argv(
    src: str, target: dict, *, dry_run: bool = False, only: tuple[str, ...] = (), checksum: bool = False
) -> list[str]:
    """ARGV for one night's push. No shell anywhere — `--` before the operands so a path can never be
    read as an option, and the host/user were pattern-validated for the same reason. The archive's own
    marker is excluded from the push AND from the dry-run, deliberately in one place: the three callers
    share this argv, and the bug they shared came from one of them seeing a file the others wrote."""
    # UNDER ITS OWN NAME. `src/` (trailing slash = the directory's CONTENTS) into `share/<name>/`, so a
    # night lands as `share/2026-09-15/`, the shape the mount form and every reader of a captures tree
    # expect. Until 2026-09-20 this sent the contents into `share/` itself, so every night would have
    # flattened into one directory — unnoticed because no night had ever been pushed by this path.
    remote = f"{target['share'].rstrip('/')}/{os.path.basename(src.rstrip('/'))}/"
    dest = f"{target['user']}@{target['host']}:{remote}" if target.get("user") else f"{target['host']}:{remote}"
    ssh = [
        "ssh",
        "-p",
        str(target.get("port", 22)),
        "-o",
        "BatchMode=yes",  # never hang the daemon on a password prompt
        "-o",
        "StrictHostKeyChecking=accept-new",
    ]
    if target.get("identity"):
        ssh += ["-i", target["identity"]]
    argv = [
        "rsync",
        "-rlt",
        "--partial",
        "--timeout=120",
        f"--exclude={_ARCHIVE_MARKER}",
        "-e",
        " ".join(shlex.quote(a) for a in ssh),
    ]
    if only:  # rsync takes the first pattern that matches, so the catch-all comes last
        argv += [*(f"--include={pattern}" for pattern in only), "--exclude=*"]
        # The folder's own mtime moves with every file beside the ones asked about. Left in, a seal that the
        # remote holds reads as pending because another seal came or went.
        argv += ["--omit-dir-times"]
    if checksum:  # compare the bytes on both sides, not the size and the mtime
        argv += ["--checksum"]
    if dry_run:
        argv += ["--dry-run", "--itemize-changes"]
    argv += ["--", src.rstrip("/") + "/", dest]
    return argv


async def _run(argv: list[str], timeout: float) -> tuple[int, str]:
    try:
        p = await asyncio.create_subprocess_exec(
            *argv, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT
        )
        out, _ = await proc_util.communicate(p, timeout)
        return p.returncode or 0, (out or b"").decode("utf-8", "replace")
    except FileNotFoundError:
        return 127, f"{argv[0]}: not installed on this box"
    except asyncio.TimeoutError:
        return 124, f"timed out after {timeout:.0f}s"
    except OSError as e:
        # ITS OWN CODE, never 1. An ssh `test -d` that the remote answers "no" exits 1, so a program that
        # could not start read as "connected, but the folder is not there". 126 is the shell's code for
        # a command that is there and cannot run.
        return 126, f"{argv[0]}: cannot start — {e!r}"


def target_name(target: dict) -> str:
    """Which remote a night went to, for its marker: the host, the port and the folder, and no account."""
    port = f":{target['port']}" if target.get("port") else ""
    return f"{target['protocol']}://{target.get('host', '')}{port}/{target.get('share', '').strip('/')}"


async def push_night(src: str, target: dict, timeout: float = 1800.0, *, only: tuple[str, ...] = ()) -> dict:
    """Mirror one night directory to a transfer target. Returns
    {ok, verified, detail}, and `link_failure` on a failure: true when the next night would fail for the
    same reason (`_LINK_FAILURE_RCS`), and false when this one night did. `verified` is only true when a follow-up --dry-run finds NOTHING left to
    transfer, i.e. the remote genuinely matches. That distinction is the same one VIGIL-HARDENING-II §1.3
    had to make for the local mirror: "we ran a copy" is not "a second copy exists", and only the latter
    may release a night to the retention gate."""
    refusal = push_refusal(target)
    if refusal is not None:
        return {"ok": False, "verified": False, "detail": refusal}
    rc, out = await _run(rsync_argv(src, target, only=only), timeout)
    if rc != 0:
        return {
            "ok": False,
            "verified": False,
            "detail": out.strip()[-800:] or f"rsync exit {rc}",
            "link_failure": rc in _LINK_FAILURE_RCS,
        }
    if not target.get("verify", True):
        return {"ok": True, "verified": False, "detail": "copied (verification disabled)"}
    rc2, out2 = await _run(rsync_argv(src, target, dry_run=True, only=only), min(timeout, 300.0))
    pending = _pending_items(out2)
    if rc2 == 0 and not pending:
        # THE CRITERION THE ARGV ASKS FOR, and not one word more. `rsync_argv` builds `-rlt --partial`
        # and asks for `--checksum` nowhere, so this pass and the copy before it both compare size and
        # mtime; a file that arrived corrupted with both intact clears them. This string read "copied and
        # verified byte-for-byte" until 2026-11-29 (row
        # `2026-11-28-rsync-push-claims-byte-for-byte-over-size-and-mtime`), which is a claim about bytes
        # nothing here read. `confirm_night` already stated the honest criterion in its own docstring.
        return {
            "ok": True,
            "verified": True,
            "detail": "copied; the remote holds every file at the same size and mtime (no bytes compared)",
        }
    return {
        "ok": True,
        "verified": False,
        "detail": f"copied, but re-check still lists {len(pending)} item(s) — not confirmed: "
        + "; ".join(ln.strip() for ln in pending[:3]),
        "link_failure": rc2 in _LINK_FAILURE_RCS,
    }


def _pending_items(dry_run_out: str) -> list[str]:
    """The itemized lines of an rsync `--dry-run --itemize-changes` that name something still to
    transfer — rsync's own summary chatter stripped. Empty ⇒ the remote matches the source.

    A `.d` line is a folder that the remote HOLDS and whose time or mode differs. No file waits behind it:
    the `.archived` marker moves the time of its own night folder after each push. A folder that the remote
    does not hold reads `cd`, and it still counts."""
    return [
        ln
        for ln in dry_run_out.splitlines()
        if ln.strip()
        and not ln.startswith(("sending", "sent ", "total size", "cannot delete", "created directory", ".d"))
    ]


# Exit codes that are NOT ABOUT THIS TREE, so the next night gets the same answer: stop asking and hold
# each night. 255 = ssh failed. 30 = rsync's timeout in data send or receive, and 10 = its socket error;
# both are the link. 12 = an error in rsync's protocol data stream: the far end stopped in the middle,
# which a link that broke gives and a full remote disk gives too, so the code does not say which. Our
# own: 124 (timeout), 127 (the program is not installed) and 126 (it is there and cannot start).
# The name and the `link_failure` key are older than 12 and 126; read them as "stop the loop".
_LINK_FAILURE_RCS = frozenset({255, 30, 12, 10, 124, 127, 126})


async def confirm_night(
    src: str, target: dict, timeout: float = 300.0, *, only: tuple[str, ...] = (), checksum: bool = False
) -> tuple[bool, bool]:
    """Does the remote HOLD this tree right now? `(confirmed, reachable)`.

    THE RETENTION GATE FOR A TRANSFER TARGET. The mount form confirms a mirror per file against a path
    it can stat (`nightarchive._mirror_matches`); an rsync target has no path to stat, so until
    2026-09-20 the pruner either skipped the gate entirely for it or fell back to the `.archived`
    marker — which records that a copy was once MADE, not that it survives, the exact mode that lost
    data on 2026-07-25 (6 of 10 nights marked against a volume that was gone). This asks the remote:
    a `--dry-run --itemize-changes` that lists NOTHING means every source file exists there at the
    same size and mtime. FAILS SAFE: any non-zero exit, timeout, missing rsync, or pending item is
    `confirmed=False`; a link-class failure is also `reachable=False` so the caller can stop asking."""
    if target.get("protocol") != "rsync":
        return False, False
    rc, out = await _run(rsync_argv(src, target, dry_run=True, only=only, checksum=checksum), timeout)
    if rc in _LINK_FAILURE_RCS:
        return False, False
    return (rc == 0 and not _pending_items(out)), True


async def confirm_nights(captures: str, nights, target: dict, timeout: float = 300.0) -> set[str]:
    """The subset of `nights` whose remote copy could NOT be confirmed — the set retention must protect.
    Sequential and bounded: the first link-class failure marks every remaining night unconfirmed
    without asking again (a dead link fails for all of them; hammering it buys nothing). A night whose
    local directory is missing is not this function's question and is left out — there is nothing to
    protect. An empty `nights` costs no ssh session at all."""
    out: set[str] = set()
    pending = [n for n in nights if os.path.isdir(os.path.join(captures, n))]
    while pending:
        n = pending.pop(0)
        confirmed, reachable = await confirm_night(os.path.join(captures, n), target, timeout)
        if not confirmed:
            out.add(n)
        if not reachable:
            out.update(pending)
            break
    return out


def _said(out: str) -> str:
    """The last 400 characters of what a program printed: enough for its error, short enough for the page."""
    return out.strip()[-400:]


# What `ssh -v` adds about its own work. The probe asks for `-v` to read ONE line, the key of the server,
# and the rest must not push the error of the far end out of the 400 characters of `_said`.
_SSH_CHATTER = ("debug1: ", "OpenSSH_", "Authenticated to ", "Transferred: ", "Bytes per second: ")
_SSH_HOST_KEY = re.compile(r"^debug1: Server host key: (\S+ \S+)", re.M)
_SSH_NEW_HOST = re.compile(r"^Warning: Permanently added ", re.M)


def _host_key_said(out: str) -> tuple[str | None, str]:
    """`(key, rest)` of an `ssh -v` run: the key the server showed, in words for the page, and the output
    without the lines of `-v`. `key` is None when ssh named no key: the connection ended before that point,
    or a shared connection of the user's own ssh config was already open.

    THE FIRST CONTACT IS THE ONE THAT MATTERS. `accept-new` trusts whatever host answers then, and a
    changed key is refused only later. So a new key says that it is new, and what to compare it with.
    The FIRST line counts: ssh writes it before the far end can print anything of its own."""
    rest = "\n".join(ln for ln in out.splitlines() if not ln.startswith(_SSH_CHATTER))
    m = _SSH_HOST_KEY.search(out)
    if m is None:
        return None, rest
    if _SSH_NEW_HOST.search(out):
        return f"NEW host key {m[1]}: this box trusts it from now on, so check that the server has the same key", rest
    return f"host key {m[1]}", rest


async def test_target(target: dict, timeout: float = 25.0) -> dict:
    """Probe a target without moving a night. Mount kinds are a filesystem question; rsync actually
    talks to the server so a wrong key or path fails HERE rather than at 03:00."""
    if _mounts(target):
        st = await dest_status_in_time(target)
        # NAMES THE TWO CHECKS THAT RAN, and never "writable". `dest_status` stats the path and does
        # nothing else, so this arm cannot answer the question the operator presses the button to ask.
        # The criterion comes FROM `dest_status`, which applied it: deriving it here from the protocol
        # would be a second copy of that branch, free to drift away from the call that measured.
        return {
            "ok": st["ready"],
            "detail": st["reason"] or f"{st['path']} {CHECK_ROOT} and {st['checked']} — no write was attempted",
        }
    refusal = push_refusal(target)
    if refusal is not None:
        return {"ok": False, "detail": refusal}
    # DEAD SINCE 12e6a4458, and removed on 2026-11-29 while the two strings below it were corrected.
    # Two lines here built an rsync command line over `/dev/null/` and then rewrote its source operand.
    # Nothing read the list again: the probe below runs `rsync --version` and then a plain ssh `test -d`,
    # so that command line was computed, patched and dropped. The diff-scoped mutation gate is what
    # surfaced it — every mutation of a line no caller reads survives by construction, and an
    # equivalence entry over such a line would hide it for good.
    rc, out = await _run(["rsync", "--version"], 5)
    if rc == 127:
        return {"ok": False, "detail": "rsync is not installed on this box (apt install rsync)"}
    if rc != 0:  # it is there and did not run: that is not "not installed"
        return {"ok": False, "detail": _said(out) or f"rsync exit {rc}"}
    ssh = [
        "ssh",
        "-p",
        str(target.get("port", 22)),
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "StrictHostKeyChecking=accept-new",
    ]
    if target.get("identity"):
        ssh += ["-i", target["identity"]]
    who = f"{target['user']}@{target['host']}" if target.get("user") else target["host"]
    # ssh takes an IPv6 address with NO brackets (`[::1]` is a host NAME to it, and no name resolves).
    # The brackets are rsync's and the display's, so `who` keeps them for the text below.
    bare = target["host"].removeprefix("[").removesuffix("]")
    dest = f"{target['user']}@{bare}" if target.get("user") else bare
    rc, out = await _run(ssh + ["-v", "--", dest, "test", "-d", target["share"]], timeout)
    key, out = _host_key_said(out)
    if rc in (0, 1) and key is None:  # it connected, so there WAS a key: say that nobody saw it
        key = "ssh did not name the host key"
    tail = f" — {key}" if key else ""
    if rc == 0:
        # THE SAME OVERSTATEMENT AS THE MOUNT ARM, one branch down, and the row that named the mount arm
        # (`2026-11-28-test-target-claims-writable-without-a-write-probe`) did not reach it. The command
        # that just succeeded is `test -d`: it proves a directory is there and that ssh could ask. The
        # ssh user's write permission on it stays unmeasured, and a full filesystem answers the same.
        return {
            "ok": True,
            "detail": f"{who}:{target['share']} is reachable and is a directory there — no write was attempted{tail}",
        }
    if rc == 1:
        # `test -d` said no. What the remote printed stays in the answer: a login shell that refuses the
        # command exits 1 also, and only its text tells the two apart.
        said = _said(out)
        return {
            "ok": False,
            "detail": f"connected, but {target['share']} is not a directory there"
            + (f" — the remote said: {said}" if said else "")
            + tail,
        }
    return {"ok": False, "detail": (_said(out) or f"ssh exit {rc}") + tail}
