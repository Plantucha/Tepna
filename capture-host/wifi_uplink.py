# tepna-capture — wifi_uplink.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The box's Wi-Fi UPLINK: scan, join, leave, status — plus the 0600 store for a remembered network.
# Every DECISION lives in `wifi_join` (pure, gate-backed); this file is the I/O around it.
#
# 🔴 DO NOT RUN `tepna-wifi.sh` FROM AN SSH SHELL. USE THE API (`POST /api/wifi/…`).
# Measured 2026-08-30: `wpa_cli` put its CLIENT REPLY SOCKET under /tmp, and the daemon has a /tmp of its
# own (`PrivateTmp=yes`). A supplicant started from ssh could then never answer the daemon, and each Scan
# timed out while the radio was healthy. `leave` from ssh could not clear it either.
#
# Since 2026-12-25 the helper keeps the reply socket in its own folder (`wpa_cli -s`), which both sides
# see. Nobody has measured that on a box yet. One reason stays in any case: a supplicant started from ssh
# is not in the daemon's unit, so a stop of the daemon does not end it.
#
# ⚠️ THIS IS NOT THE EZ-SHARE HARVEST LINK. `cpap_harvest` associates the SAME radio with the CPAP SD
# card's own access point, using its own supplicant and control directory. One radio cannot hold two
# associations, so the two are mutually exclusive by physics, not by policy — `suspend_plan` /
# `should_resume` in the pure core encode the handover and `webmon` wires it into the harvest.
#
# 🔴 WHAT "SAVED" MEANS, PRECISELY. The owner asked for the password to be "encrypted after saving".
# What is stored is the PBKDF2-SHA1 **derivation** (the WPA PSK), and that is a ONE-WAY function, not
# encryption — there is no key and nothing to decrypt. It is the honest option available here: a
# supplicant must present the PSK to associate, so anything reversible would need the reversing key on
# the same disk, which buys nothing. What it DOES buy is real and worth having: the plaintext the owner
# typed never touches the disk, so a passphrase reused on other accounts cannot be read back off this
# box. What it does NOT buy: the stored PSK still joins that network, so the file is a credential and
# is written 0600. Never describe it to the owner as "encrypted".

from __future__ import annotations

import asyncio
import json
import logging
import os
import re

import helper_path
import proc_util
import wifi_join

log = logging.getLogger("tepna-capture")

__all__ = [
    "HELPER",
    "scan",
    "join",
    "leave",
    "connect",
    "disconnect",
    "status",
    "load_saved",
    "save_network",
    "saved_for",
    "forget_network",
    "set_autojoin",
    "rejoin_at_start",
    "public_view",
]

HELPER = "tepna-wifi.sh"
# The privilege prefix, as a constant so the gate can exercise the REAL subprocess path against a
# stub helper. Without this the only tests possible are ones that inject past `_run` entirely — which
# would leave the code that actually invokes root as the one piece nothing ever ran.
SUDO = ("sudo", "-n")
# An IPv4 CIDR anywhere in `ip -br addr` output. Needed because `wpa_cli status` reports
# `ip_address=` only when the SUPPLICANT did DHCP — with an external dhcpcd it does not, and the
# uplink would read as connected with no address, which looks like a half-broken link rather than a
# working one. The helper prints `ip -br addr show` for exactly this reason.
_IPV4_CIDR = re.compile(r"\b(\d{1,3}(?:\.\d{1,3}){3})/\d{1,2}\b")
SCAN_TIMEOUT = 25.0
#: Waits before each try of the join at the start of the daemon. A box and a router that come back from one
#: power cut do not come back together, so one try at second 0 is not enough.
START_JOIN_WAITS_S = (0, 60, 300, 900)
JOIN_TIMEOUT = 75.0  # association can take ~30 s, then DHCP on top
LEAVE_TIMEOUT = 20.0
STATUS_TIMEOUT = 10.0


async def _run(action, args=(), stdin_text=None, timeout=STATUS_TIMEOUT, runner=None):
    """Invoke the privileged helper. Returns `(rc, stdout, stderr)`.

    The PSK travels on STDIN. It must never become an argv element: /proc/<pid>/cmdline is
    world-readable, so an argument is visible to every local user for the lifetime of the call."""
    if runner is not None:  # tests inject; production never passes this
        return await runner(action, args, stdin_text)
    path = helper_path.resolve(HELPER)
    warn = helper_path.grant_warning(path)
    if warn:
        # Refusing rather than warning: running THIS script under sudo from a user-writable mount is a
        # root escalation, and it is the one failure mode a Wi-Fi feature must not introduce.
        return 126, "", warn
    proc = await asyncio.create_subprocess_exec(
        *SUDO,
        path,
        action,
        *[str(a) for a in args],
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        # THROUGH THE HELPER, which kills AND REAPS the child on expiry. This site bounded the await
        # but not the process, exactly what test_every_bounded_wrapper_routes_through_the_helper
        # forbids — and that gate could not SEE it, because the call was split across two lines and
        # the scan is line-based. The 2026-09-28 reformat joined the line and the gate spoke up.
        out, err = await proc_util.communicate(proc, timeout, (stdin_text or "").encode())
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except ProcessLookupError:  # it exited between the timeout and the kill
            pass
        return 124, "", f"{action} timed out after {timeout:.0f}s"
    return proc.returncode, out.decode(errors="replace"), err.decode(errors="replace")


async def scan(runner=None):
    """Visible networks, strongest first."""
    rc, out, err = await _run("scan", timeout=SCAN_TIMEOUT, runner=runner)
    if rc != 0:
        return {"ok": False, "error": err.strip() or f"scan failed (rc={rc})", "networks": []}
    return {"ok": True, "networks": wifi_join.parse_scan_results(out)}


async def join(ssid, passphrase, security=wifi_join.SECURED, runner=None, ssid_hex=None):
    """Associate with `ssid`. The passphrase is derived here and sent on stdin; it is never logged,
    never stored, and never returned.

    `ssid_hex` is the name itself when it came from a scan row (`wifi_join.name_bytes`)."""
    ok, error = wifi_join.validate_passphrase(ssid, passphrase, security, ssid_hex)
    if not ok:
        return {"ok": False, "error": error}
    raw, _ = wifi_join.name_bytes(ssid, ssid_hex)
    psk = "OPEN" if security == wifi_join.OPEN else wifi_join.derive_psk(raw, passphrase)
    # The name goes as hex: no byte of it can then add a line to the config that root starts on.
    text = f"{raw.hex()}\n{psk}\n"
    rc, out, err = await _run("join", stdin_text=text, timeout=JOIN_TIMEOUT, runner=runner)
    if rc != 0:
        return {"ok": False, "error": f"could not join {ssid}: {err.strip() or f'rc={rc}'}"}
    joined = {"ok": True, "ssid": ssid, "detail": out.strip()}
    if not _address(out):
        # Joined is still the truth, and the key is right, so the caller keeps it. A link with no address
        # carries nothing, so the answer names that too.
        joined["warning"] = f"joined {ssid}, but the link has no address from that network yet"
    return joined


async def leave(runner=None):
    rc, out, err = await _run("leave", timeout=LEAVE_TIMEOUT, runner=runner)
    if rc != 0:
        return {"ok": False, "error": err.strip() or f"could not bring the uplink down (rc={rc})"}
    return {"ok": True, "detail": out.strip()}


async def status(runner=None):
    """Current uplink state. Never starts anything — see the helper's `status` branch."""
    rc, out, err = await _run("status", timeout=STATUS_TIMEOUT, runner=runner)
    if rc != 0:
        return {"ok": False, "state": "unknown", "error": err.strip() or f"rc={rc}"}
    st = {"ok": True, "state": "down", "ssid": None, "ip": None}
    for line in out.splitlines():
        line = line.strip()
        if line.startswith("wpa_state="):
            st["state"] = "up" if line[10:] == "COMPLETED" else line[10:].lower()
        elif line.startswith("ssid="):
            st["ssid"] = line[5:] or None
        elif line.startswith("ip_address="):
            st["ip"] = line[11:] or None
    if not st["ip"]:
        m = _IPV4_CIDR.search(out)
        if m:
            st["ip"] = m.group(1)
    return st


def _address(out):
    """The IPv4 address that the network gave, from the `ip -br addr` line of a join, or None. PURE.

    169.254.x.x is no answer of a network: `dhcpcd` takes such an address itself when nobody answers."""
    return next((a for a in _IPV4_CIDR.findall(out) if not a.startswith("169.254.")), None)


# ── the remembered network ────────────────────────────────────────────────────────────────────────
def _store_path(root):
    return os.path.join(root, "wifi-uplink.json")


def load_saved(root):
    """The remembered network, or None. Includes the PSK — callers must not hand this to the UI."""
    try:
        with open(_store_path(root), encoding="utf-8") as fh:
            rec = json.load(fh)
    except (OSError, ValueError):
        # Absent is the normal state; corrupt is treated the same, because a half-written credential
        # file cannot be repaired and must not become a partial join attempt.
        return None
    return rec if isinstance(rec, dict) and rec.get("ssid") else None


def save_network(root, ssid, passphrase, security=wifi_join.SECURED, ssid_hex=None):
    """Remember `ssid`, storing only the DERIVATION. Returns the public view."""
    ok, error = wifi_join.validate_passphrase(ssid, passphrase, security, ssid_hex)
    if not ok:
        raise ValueError(error)
    raw, _ = wifi_join.name_bytes(ssid, ssid_hex)
    rec = {
        "ssid": ssid,
        "ssid_hex": raw.hex(),  # the rejoin after a harvest needs the name, not its printed text
        "security": security,
        "psk": None if security == wifi_join.OPEN else wifi_join.derive_psk(raw, passphrase),
        "autojoin": True,  # a person joined it, so the box joins it again after a restart
    }
    _write_saved(root, rec)
    return public_view(rec)


def set_autojoin(root, wanted):
    """Store if the start of the daemon joins the saved network. False when nothing is saved."""
    rec = load_saved(root)
    if rec is None:
        return False
    try:
        _write_saved(root, {**rec, "autojoin": bool(wanted)})
    except OSError as e:
        # A Disconnect must still take the box off the network, so this never raises.
        log.warning("wifi: could not store that the start joins '%s': %s (%r)", rec["ssid"], bool(wanted), e)
        return False
    return True


def _write_saved(root, rec):
    path = _store_path(root)
    # 0600 BEFORE the write, not after: a file created world-readable and chmod'd afterwards is
    # readable for the window in between, and that window is all an attacker needs.
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(rec, fh)


def saved_for(root, ssid, ssid_hex=None):
    """The remembered network when it IS this one, else None. Includes the PSK, like `load_saved`.

    The bytes decide: a scan row and a typed text can name one network in two ways."""
    raw, error = wifi_join.name_bytes(ssid, ssid_hex)
    rec = load_saved(root)
    if error or rec is None or wifi_join.name_bytes(rec["ssid"], rec.get("ssid_hex"))[0] != raw:
        return None
    return rec


def forget_network(root):
    global _choice
    if _choice != _OFF:
        _choice = None  # the key in memory goes with the file
    try:
        os.unlink(_store_path(root))
    except OSError:
        return False
    return True


def public_view(rec):
    """What may cross the API boundary: never the PSK, only whether one is held."""
    if not rec:
        return None
    return {
        "ssid": rec.get("ssid"),
        "security": rec.get("security", wifi_join.SECURED),
        "has_credential": bool(rec.get("psk")),
    }


# ── the harvest handover ──────────────────────────────────────────────────────────────────────────
# One radio cannot hold two associations, so the uplink must let go before `cpap_harvest` joins the SD
# card's AP. Both harvest callers (the nightly loop in capture.py and the manual pull in webmon.py) go
# through these, so the handover cannot be implemented in one and forgotten in the other.
#
# The join at the start is a third user of that radio. `_RADIO` makes one step of it: a harvest waits for a
# join in progress, and a join never starts while a harvest has the radio. A harvest never waits for
# another harvest, so a harvest that died between the two calls below blocks the join only, and no card.
#
# Two harvests can overlap (the nightly loop and a manual pull), so only the LAST one to end joins. `_owed`
# keeps until then that one of them took an uplink down, or that a person connected while one had the radio.
_RADIO = asyncio.Lock()
_harvests = 0
_owed = False
#: What a person last did on the page since the daemon started: None for nothing, `_OFF` for a Disconnect,
#: or the network of the last Connect. The saved file cannot answer that: a Connect with no "remember"
#: leaves the old network in it. In memory only, because it can hold a passphrase.
_OFF = "off"
_choice: str | dict | None = None


async def connect(ssid, passphrase, security=wifi_join.SECURED, runner=None, ssid_hex=None):
    """`join` for a person: it waits for the radio, and a harvest that ends later respects it."""
    global _choice, _owed
    async with _RADIO:
        r = await join(ssid, passphrase, security, runner=runner, ssid_hex=ssid_hex)
        if r.get("ok"):
            _choice = {"ssid": ssid, "ssid_hex": ssid_hex, "security": security, "psk": passphrase}
            _owed = _harvests > 0  # the card can take this network down before the harvest ends
        return r


async def disconnect(runner=None):
    """`leave` for a person: it waits for the radio, and a harvest that ends later joins nothing."""
    global _choice
    async with _RADIO:
        _choice = _OFF
        return await leave(runner=runner)


async def rejoin_at_start(root, sleep=asyncio.sleep, runner=None):
    """Join the saved network again after a restart. `(joined, detail)`; `detail` is None with no wish.

    Only a stored `autojoin: true` is a wish: a person pressed Connect, and no Disconnect came after it. A
    file from before that key does not say it, so the box waits for the next Connect."""
    detail = None
    for wait in START_JOIN_WAITS_S:
        await sleep(wait)
        async with _RADIO:
            saved = load_saved(root)  # read at each try: a person can change it between two tries
            if saved is None or saved.get("autojoin") is not True:
                return False, detail
            if _harvests:
                detail = "a card harvest has the radio"
                continue
            if (await status(runner=runner)).get("state") == "up":
                return False, "the uplink is up"
            r = await _join_saved(saved, runner)
        if r.get("ok"):
            log.info("wifi: joined '%s' again after the start", saved["ssid"])
            if r.get("warning"):
                log.warning("wifi: %s", r["warning"])
            return True, None
        detail = r.get("error")
        log.info("wifi: '%s' did not come back yet: %s", saved["ssid"], detail)
    log.warning("wifi: the saved network did not come back after the start (%s) — press Connect to try again", detail)
    return False, detail


async def _join_saved(saved, runner):
    return await join(
        saved["ssid"],
        saved.get("psk") or "",
        saved.get("security", wifi_join.SECURED),
        runner=runner,
        ssid_hex=saved.get("ssid_hex"),  # absent in a file from before this key: the text is the name
    )


async def suspend_for_harvest(root, runner=None):
    """Take the radio for a harvest: `(suspended, detail)`. Each call owes one `resume_after_harvest`."""
    global _harvests, _choice
    async with _RADIO:
        suspended, detail = await _suspend(root, runner)
        _harvests += 1  # after the call: a caller that got an exception owes no resume
        if suspended and _choice == _OFF:
            _choice = None  # the uplink was up again, so that Disconnect is over
        return suspended, detail


async def _suspend(root, runner):
    """`(suspended, detail)` — drop the uplink so the harvest can take the radio.

    ⚠️ A joined uplink with NO saved credential is deliberately left alone. Dropping it would be
    one-way — nothing could rejoin it — and the harvest's own default-route guard then refuses and
    skips the day. Losing a night of CPAP files beats making the box unreachable with no way back."""
    saved = load_saved(root)
    st = await status(runner=runner)
    state = wifi_join.JOINED if st.get("state") == "up" else wifi_join.IDLE
    act, detail = wifi_join.suspend_plan(state, (saved or {}).get("ssid"))
    if not act:
        return False, detail
    r = await leave(runner=runner)
    if not r.get("ok"):
        return False, f"could not suspend the uplink: {r.get('error')}"
    return True, detail


async def resume_after_harvest(root, suspended, harvest_ok=None, runner=None):
    """`(resumed, detail)` — put the uplink back. Call from a `finally`.

    `suspended` is what `suspend_for_harvest` answered, or None when the harvest never asked for the radio.

    While another harvest still has the radio it joins nothing: the last one to end joins, for all of them.
    That join comes only when one of them took the uplink down, or when a person connected in the middle. A
    link that failed by itself stays down.

    The last act of a person decides the network. After a Disconnect it joins nothing. After a Connect it
    joins that network, and with neither it joins the saved one.

    ⚠️ `harvest_ok` does not gate the decision — see `wifi_join.should_resume`. A harvest that crashed
    is precisely when the box most needs to be reachable again."""
    global _harvests, _owed
    if suspended is None:
        return False, "the harvest did not take the radio"
    async with _RADIO:  # to the end of the join: a Disconnect in the middle of it would lose
        _harvests = max(0, _harvests - 1)
        _owed = _owed or suspended
        if _harvests:
            return False, "another card harvest has the radio"
        state, _owed = wifi_join.SUSPENDED if _owed else wifi_join.IDLE, False
        if _choice == _OFF:
            return False, "a person disconnected the uplink"
        wanted = load_saved(root)
        if isinstance(_choice, dict):
            wanted = _choice
            if (await status(runner=runner)).get("state") == "up":
                return False, "the uplink is up"
        act, detail = wifi_join.should_resume(state, (wanted or {}).get("ssid"), harvest_ok)
        if not act:
            return False, detail
        r = await _join_saved(wanted, runner)
    if not r.get("ok"):
        return False, f"could not restore the uplink: {r.get('error')}"
    return True, f"{detail} — {r['warning']}" if r.get("warning") else detail
