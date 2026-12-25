# tepna-capture — bonding.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# BLE scan / bond / forget helpers, driven through `bluetoothctl`. Polar H10 (and several PMD
# peripherals) REFUSE the PMD service on an unauthenticated link and drop the connection ~1-2 s
# after connect (cf. bleak issue #1943, "Insufficient Authentication 0x05 on PMD Control write").
# The fix, verified on hardware 2026-07-16, is a one-time Just-Works bond BEFORE bleak connects:
# a single continuous bluetoothctl session that registers a NoInputNoOutput agent, scans, then
# trust + pair. Once `Bonded: yes` is stored, `BleakClient(addr)` connects in ~0.2 s and holds.
#
# These are async wrappers around bluetoothctl (the proven path) rather than bleak.pair(), because
# bleak's pairing still needs a system agent and the scripted bluetoothctl session is what we know
# works headless. Adapter-aware so a multi-radio host bonds on the intended dongle.

from __future__ import annotations
import asyncio, logging, re
import proc_util
import link_rssi
from dataclasses import dataclass, asdict

log = logging.getLogger("tepna.bonding")

_ADDR_RE = re.compile(r"Device ([0-9A-F:]{17}) (.+)")
# bluetoothctl emits PROPERTY UPDATES in the same `Device <addr> <rest>` shape as announcements:
#     [NEW] Device AA:BB:CC:DD:E0:15 Polar Sense 0C301E3F
#     [CHG] Device AA:BB:CC:DD:E0:15 RSSI: 0xffffffd8 (-40)
# so a naive capture takes "RSSI: 0xffffffd8 (-40)" for the device's NAME. That is not cosmetic: the
# monitor infers vendor/model from the name, finds no match, and the identity gate then refuses to
# remember the sensor at all — "not recognised — needs vendor, model" for a device sitting at -40 dBm
# (observed 2026-07-19 on a Verity that BlueZ knew perfectly well as "Polar Sense 0C301E3F").
_PROP_RE = re.compile(
    r"^(RSSI|TxPower|ManufacturerData|ServiceData|UUIDs?|Connected|Paired|Bonded|"
    r"Trusted|Blocked|LegacyPairing|CablePairing|Appearance|Icon|Adapter|Name|Alias|Class|Modalias|"
    r"AdvertisingFlags|AdvertisingData|AddressType|PreferredBearer|WakeAllowed|ServicesResolved|"
    r"Battery Percentage)\b(?:\.[0-9A-Za-z-]+)*\s*(?::|is\s+nil\b)",
    re.I,
)
# ⚠️ THE SECOND FORM, `<Property> is nil`, is what bluetoothctl prints when a property is CLEARED, and the
# colon-only pattern let it through as a NAME: measured on vigil 2026-10-10, the Devices list showed
# "TxPower is nil" for the AirSense 11 (BlueZ had its real "ResMed …" name cached) and "RSSI is nil" for a
# dozen neighbours — each a real device hidden behind a status message.
# A DICTIONARY PROPERTY CARRIES A SUFFIX (board #23544, B1): `ManufacturerData.Key: 0x006b`,
# `ServiceData.<uuid>:`. Without the suffix in the pattern such a line became the name, and the real name
# could not replace it, because only a placeholder gives way.
# A `Name:` line is the one property line whose VALUE is a name.
_NAME_LINE_RE = re.compile(r"^Name:\s*(\S.*)$")
_INFO_NAME_RE = re.compile(r"^[ \t]*Name:[ \t]*(\S.*)$", re.M)
# A name bluetoothctl synthesises from the address ("AA-BB-CC-DD-E0-15") carries no vendor information;
# a real one must be allowed to replace it when a later line supplies it.
_ADDR_NAME_RE = re.compile(r"^[0-9A-F]{2}([-:][0-9A-F]{2}){5}$", re.I)
_RSSI_LINE_RE = re.compile(r"Device ([0-9A-F:]{17}) RSSI:.*?\((-?\d+)\)", re.I)
# WHAT THE RADIO HEARD (board #19406, U24-1). bluetoothctl prints a `[NEW] Device` line for each KNOWN
# device when it starts, before any scan, and the `devices` command prints the same list again. Only
# two kinds of line need an advertisement: an RSSI update, and a `[NEW] Device` line between the two
# discovery markers. The tag can carry colour codes, so the pattern allows them before the bracket.
_NEW_LINE_RE = re.compile(r"NEW[^\]\n]*\] Device ([0-9A-F:]{17}) ")
_SCAN_STARTED = "Discovery started"
_SCAN_STOPPED = "Discovery stopped"
# A scan that did not start says so in place of the start marker. The reason is absent in some versions.
_SCAN_REFUSED_RE = re.compile(r"(?:Failed to start discovery(?::[ \t]*([\w.]+))?|(No default controller available))")


def scan_refusal(transcript: str) -> str | None:
    """Why discovery did not start, in the words of BlueZ; None when it started, or when nothing says that it
    did not. PURE. A refused scan and a deaf radio both show no device (board #23573, B3)."""
    if _SCAN_STARTED in transcript:
        return None
    m = _SCAN_REFUSED_RE.search(transcript)
    return None if m is None else m.group(1) or m.group(2) or "no reason given"


def heard_addresses(transcript: str) -> set:
    """The addresses that a scan transcript shows as RECEIVED. PURE. A transcript with no start marker
    has no scan span, so only its RSSI lines count."""
    heard = {m.group(1) for m in _RSSI_LINE_RE.finditer(transcript)}
    span = transcript.partition(_SCAN_STARTED)[2].partition(_SCAN_STOPPED)[0]
    return heard | {m.group(1) for m in _NEW_LINE_RE.finditer(span)}


def is_property_line(name: str) -> bool:
    """True when a captured `Device <addr> <rest>` tail is a property update, not a device name."""
    return bool(_PROP_RE.match((name or "").strip()))


def is_placeholder_name(name: str) -> bool:
    """True when the name carries no identifying information — empty, or the address restated."""
    n = (name or "").strip()
    return not n or bool(_ADDR_NAME_RE.match(n))


# Names worth foregrounding in the scan list. `hrm`/`808`/`coospo` cover third-party chest straps that
# speak the standard Heart Rate Service (a Coospo HRM808S advertises as "808S 0022265" — no vendor word
# in the name at all, so without the model hint it sorts in with the neighbours' speakers).
_HEALTH_HINT = re.compile(
    r"polar|verity|muse|o2ring|wellue|viatom|checkme|oxy|sense|coospo|hrm|"
    r"\b808s?\b|magene|wahoo|garmin|decathlon|scosche",
    re.I,
)


@dataclass
class Found:
    address: str
    name: str
    rssi: int | None = None
    bonded: bool | None = False  # None: `info` did not answer, so the state was not read
    connected: bool | None = False
    health: bool = False  # matches a known sensor name pattern (UI can foreground these)
    # The radio RECEIVED this device in the scan span. False for a device that only the BlueZ store
    # lists: `devices` prints each known device, and no advertisement is necessary for that.
    heard: bool = False
    # From BlueZ's cached `info`, for a device that advertises no name: the most specific service BlueZ
    # can name ("Tile, Inc."), else the manufacturer company id ("maker 0x038d"). ∅ None when neither.
    label: str | None = None
    # What the device IS, when its advertisement says so unambiguously: "cpap" for the ResMed service
    # FD56, so the UI can offer pairing instead of a BlueZ bond the AirSense does not use.
    kind: str | None = None


class ScanList(list):
    """The devices of one scan. `refused` holds the reason when discovery did not start: the list then holds
    the BlueZ store only, and it says nothing about what the radio can hear."""

    refused: str | None = None

    @property
    def busy(self) -> bool:
        """Another scan holds the radio. That is no fault of the radio, and no proof that it hears."""
        return "InProgress" in (self.refused or "")


#: 16-bit service UUIDs that identify a device class outright. FD56 is ResMed's (Bluetooth SIG member
#: UUID); the AirSense 11 carries it in every advert.
_KIND_BY_SERVICE = {"0000fd56-0000-1000-8000-00805f9b34fb": "cpap"}
_INFO_UUID_RE = re.compile(r"^\s*UUID:\s*(.*?)\s*\(([0-9a-f-]{36})\)\s*$", re.I | re.M)
_INFO_MAKER_RE = re.compile(r"^\s*ManufacturerData\.?\s*Key:\s*0x([0-9a-f]{1,4})\b", re.I | re.M)
#: BlueZ's descriptions that name a PROFILE every device carries, not a maker or a product — useless as a label.
_GENERIC_SERVICE = frozenset(
    {"unknown", "vendor specific", "generic access profile", "generic attribute profile", "device information"}
)


def describe_info(info: str) -> dict:
    """`bluetoothctl info` → {"label", "kind"} for a device that may advertise no name. PURE.

    The label is the first service description BlueZ resolved that names something specific, else the
    manufacturer company id; never a guess. Measured 2026-10-10 on vigil: an unnamed FE:C2:… tag carries
    "Tile, Inc. (0000feed-…)", and the AirSense 11 carries FD56 + company 0x038d."""
    label = kind = None
    for desc, uuid in _INFO_UUID_RE.findall(info):
        kind = kind or _KIND_BY_SERVICE.get(uuid.lower())
        if label is None and desc.strip().lower() not in _GENERIC_SERVICE:
            label = desc.strip()
    if label is None:
        m = _INFO_MAKER_RE.search(info)
        if m:
            label = f"maker 0x{int(m.group(1), 16):04x}"
    return {"label": label, "kind": kind}


async def _btctl(script: str, timeout: float = 20.0) -> str | None:
    """Feed a newline script to one bluetoothctl session; return combined stdout+stderr."""
    proc = await asyncio.create_subprocess_exec(
        "bluetoothctl", stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT
    )
    try:
        # proc_util.communicate KILLS AND REAPS the child on expiry. This was the one sibling that
        # already called `proc.kill()` — the fix and the proof it was known — but it never reaped,
        # leaving a zombie for the daemon's lifetime (CAPTURE-HOST-DEEP-AUDIT §E1).
        out, _ = await proc_util.communicate(proc, timeout, script.encode())
    except asyncio.TimeoutError:
        # ∅ None, not "" (ABSENCE-SURVEY 3720ab19bc82): bluetoothctl never answered, so the bond, trust and
        # connect state were NOT read. An empty transcript reads as "Bonded: no", which drove a forced
        # re-pair, spent a re-bond attempt and logged "BlueZ reports no bond" on no evidence at all.
        return None
    return out.decode(errors="replace")


async def _delayed_script(lines: list[tuple[float, str]]) -> str:
    """Run bluetoothctl, emitting each (delay_before, command) with real waits between — needed so
    `scan on` has time to discover before `pair`, in ONE session (cross-session loses the cache).

    Returns the transcript even when the session had to be killed: a partial transcript can still PROVE
    something (`Pairing successful`). A caller that reads an ABSENCE from it uses `_delayed_session`."""
    return (await _delayed_session(lines))[0]


async def _delayed_session(lines: list[tuple[float, str]]) -> tuple[str, bool]:
    """`(transcript, complete)`. `complete` is False when bluetoothctl hung or died and was killed, so
    the transcript is cut short: what it LACKS is not evidence of anything.

    THE CHILD ENDS WITH THE SESSION, whatever ends it (board #23544, B4). A cancelled session left its
    `bluetoothctl` alive with `scan on` in force, and that held the discovery of the adapter."""
    proc = await asyncio.create_subprocess_exec(
        "bluetoothctl", stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT
    )
    chunks: list[bytes] = []

    async def drain():
        # One condition, no `break`: an inverted EOF test here spins on a closed pipe without yielding.
        while b := await proc.stdout.read(4096):
            chunks.append(b)

    reader = asyncio.create_task(drain())
    # `proc.stdin` is `StreamWriter | None` in the stubs; it is non-None here because the process was
    # created with `stdin=PIPE`. Bound once rather than narrowed at each of the three uses — one name
    # to keep true, and the assertion states the precondition where it is established.
    assert proc.stdin is not None
    stdin = proc.stdin
    complete = True
    try:
        for delay, cmd in lines:
            if delay:
                await asyncio.sleep(delay)
            stdin.write((cmd + "\n").encode())
            await stdin.drain()
        await asyncio.sleep(0.5)
        stdin.close()
        await asyncio.wait_for(proc.wait(), timeout=5)
    except (asyncio.TimeoutError, ProcessLookupError, ConnectionError):
        # A bluetoothctl that EXITED EARLY closes its pipe, and the next `drain` raises a
        # ConnectionError (board #19406, U24 N4). That is a cut-short transcript too, and the process
        # is already gone, so the kill can find nothing.
        complete = False
        try:
            proc.kill()
        except ProcessLookupError:
            pass  # deliberate: the process ended by itself, and `complete` is already False
    except BaseException:
        # The kill comes first: it closes the pipe. A grandchild can hold the pipe, and then the reader has
        # no end of its own.
        await proc_util.kill(proc)
        reader.cancel()
        await asyncio.gather(reader, return_exceptions=True)
        raise
    await reader
    return b"".join(chunks).decode(errors="replace"), complete


def _adapter_prefix(adapter_mac: str | None) -> list[tuple[float, str]]:
    return [(0, f"select {adapter_mac}")] if adapter_mac else []


async def bluez_address(adapter_mac: str | None) -> str | None:
    """The address BlueZ knows the configured adapter by — the ONLY form `bluetoothctl select` accepts.

    A Zephyr HCI dongle carries TWO addresses: the one the kernel/`hciconfig` reports (what an operator
    reads off `hciconfig` and pins as `adapter:`), and the static-random identity BlueZ assigned it
    because the controller has no public one — `bluetoothctl list` shows only the second. `select <the
    first>` therefore prints `Controller … not available` and bluetoothctl CARRIES ON ON THE DEFAULT
    CONTROLLER, so every bond/forget/power-cycle "pinned" to that dongle silently ran on whichever
    adapter BlueZ had marked [default] — on 2026-09-12 the OTHER Zephyr dongle. bleak never saw this: it
    takes `hciN`, which `link_rssi.resolve_hci` derives from the kernel address just fine. Two views
    of one radio, and only the bluetoothctl path was reading the wrong one.

    Resolution: the configured address is returned as-is when BlueZ lists it (a Sena/Intel/UB500, or an
    operator who already pinned the BlueZ form); otherwise it is mapped to its hciN and back through
    BlueZ's D-Bus view. Unresolvable ⇒ the configured value, unchanged and WARNED — the failure then
    reads `Controller X not available` in the transcript instead of vanishing; refusing outright would
    turn a resolver hiccup into a strap that never bonds."""
    addr, listed = await _resolve_bluez(adapter_mac)
    if not listed:
        log.warning(
            "bonding: adapter %s is not an address BlueZ lists — bluetoothctl `select` will fall "
            "through to the default controller",
            adapter_mac,
        )
    return addr


async def _resolve_bluez(adapter_mac: str | None) -> "tuple[str | None, bool]":
    """(the address to hand `select`, whether BlueZ LISTS it). SILENT: each caller decides what to say.

    One resolver, two readings of its failure. `bluez_address` above keeps the lenient one and warns,
    because refusing outright would turn a resolver hiccup into a strap that never bonds. A caller
    about to do something DISRUPTIVE needs the fact itself, and `bluez_lists` gives it that."""
    if not adapter_mac:
        return None, True  # unpinned: the default controller IS the intended target
    key = adapter_mac.upper()
    by_bluez = await link_rssi.dbus_hci()
    if key in by_bluez:
        return key, True
    hci = await link_rssi.resolve_hci(key, refresh=True)
    if hci:
        for addr, name in by_bluez.items():
            if name == hci:
                return addr, True
    return adapter_mac, False


async def bluez_lists(adapter_mac: str | None) -> bool:
    """Whether `bluetoothctl select` would really AIM at the configured adapter.

    True when nothing is pinned, and when the resolution finds the pin in BlueZ's own view. FALSE
    means `select` prints `Controller ... not available` and bluetoothctl CARRIES ON ON THE DEFAULT
    CONTROLLER — so a caller that is about to power-cycle "the pinned radio" would cycle a healthy
    one. A pinned radio that leaves the bus is exactly that state, and the watchdog's L2 rung reads
    this before it resets anything (capture.py, Tern batch 32 row A3)."""
    return (await _resolve_bluez(adapter_mac))[1]


async def radios_unlisted(hcis) -> "dict[str, bool | None]":
    """`radio_unlisted` for many radios from ONE reading of BlueZ, so a poll of the whole box costs the
    same as a poll of one radio. `{hciN: True | False | None}`, with the same two-miss rule."""
    out: dict[str, bool | None] = dict.fromkeys([h for h in hcis if h])
    for last in (False, True):
        left = [h for h in out if out[h] is None]
        if not left:
            break
        by_bluez = await link_rssi.dbus_hci()
        if not by_bluez:
            break
        for h in left:
            if h in by_bluez.values():
                out[h] = False
            elif last:
                out[h] = True
    return out


async def radio_unlisted(hci: str | None) -> "bool | None":
    """Whether BlueZ LACKS the radio `hci` that the kernel has. None when that cannot be told.

    A kernel radio can be `UP RUNNING` and answer HCI commands while BlueZ does not know it. Measured on
    vigil 2026-12-24 after a USB re-bind: the first HCI reset of the attach timed out, so the kernel never
    announced `hci1` on its management channel. Every connect then failed with `adapter 'hci1' not found`,
    and each kernel-side probe still read healthy.

    ∅ An EMPTY BlueZ view is None: bluetoothd is down or busctl is absent, and that says nothing about one
    radio. A miss is read twice, because one failed `busctl` call looks the same as an unlisted radio."""
    return (await radios_unlisted([hci])).get(hci or "")  # no name: no question, and None


async def select_line(adapter_mac: str | None) -> str:
    """`select <BlueZ address>\\n` for a `_btctl` script, or "" when unpinned."""
    a = await bluez_address(adapter_mac)
    return f"select {a}\n" if a else ""


def _ranked(seen: dict) -> list[Found]:
    """Known sensors first, then the strongest signal."""
    # Absence is the `is None` component; the third is the reading itself. `-(rssi or -999)` read a legal
    # 0 dBm as absent and ranked the strongest possible signal as the weakest.
    return sorted(seen.values(), key=lambda d: (not d.health, d.rssi is None, 0 if d.rssi is None else -d.rssi))


async def scan(adapter_mac: str | None = None, seconds: float = 8.0) -> ScanList | None:
    """Discover advertising devices on `adapter_mac` (or the default controller).

    ∅ `None` when bluetoothctl hung and was killed before it showed a single device: the radio was NOT
    read, and `[]` would say it heard nothing (the deafness rung restarts bluetooth on that). A cut-short
    transcript that DID show devices still returns them: seeing a device is proof whatever came after.

    A scan that BlueZ REFUSED is a third answer: the list carries the reason in `refused`."""
    script = _adapter_prefix(await bluez_address(adapter_mac)) + [
        (0.5, "scan on"),
        (seconds, "scan off"),
        (0.3, "devices"),
        (0.2, "quit"),
    ]
    out, complete = await _delayed_session(script)
    seen: dict[str, Found] = {}
    for m in _ADDR_RE.finditer(out):
        addr, name = m.group(1), m.group(2).strip()
        said = _NAME_LINE_RE.match(name)
        if said:
            name = said.group(1)
        elif is_property_line(name):
            continue  # a [CHG] property update, not an announcement
        cur = seen.get(addr)
        # LAST REAL NAME WINS, but a placeholder never overwrites a real one. First-wins lost the race
        # to whichever line bluetoothctl happened to print first.
        if cur is None or (is_placeholder_name(cur.name) and not is_placeholder_name(name)):
            seen[addr] = Found(
                address=addr, name=name, health=bool(_HEALTH_HINT.search(name)), rssi=cur.rssi if cur else None
            )
    refused = scan_refusal(out)
    if refused is not None:
        log.info("bonding: the scan did not start: %s", refused)
    elif not seen and not complete:
        return None
    heard = heard_addresses(out)
    for dev in seen.values():
        dev.heard = dev.address in heard
    # RSSI comes from the SCAN STREAM, which is the only place it exists for a device we are not
    # connected to — `info` reports it only for a live connection, so the enrichment below returned
    # None for every discovered device while the value sat in the very lines discarded above.
    for m in _RSSI_LINE_RE.finditer(out):
        f = seen.get(m.group(1))
        if f:
            f.rssi = int(m.group(2))
    # Enrich with bonded / connected (and RSSI, when a live link makes `info` report it) from `info` —
    # SELECTED: bond state is per-adapter, and an unselected `info` answers for the default controller.
    sel = await select_line(adapter_mac)
    for addr, f in seen.items():
        info = await _btctl(sel + f"info {addr}\nquit\n", timeout=8)
        if info is None:
            f.bonded = f.connected = None
            continue
        # WIDER THAN `is_bonded`, ON PURPOSE. The list decides which button the monitor offers, and a pairing
        # that left no stored key is still a pairing to offer Unbond for. The reconnect gate asks if a key is
        # stored, so it reads `Bonded: yes` only.
        f.bonded = "Bonded: yes" in info or "Paired: yes" in info
        f.connected = "Connected: yes" in info
        r = re.search(r"RSSI:.*\((-?\d+)\)", info)
        if r:
            f.rssi = int(r.group(1))
        nm = _INFO_NAME_RE.search(info)  # the authority: it wins over each line of the scan stream
        if nm:
            f.name = nm.group(1).strip()
            f.health = bool(_HEALTH_HINT.search(f.name))
        d = describe_info(info)
        f.label, f.kind = d["label"], d["kind"]
    found = ScanList(_ranked(seen))
    found.refused = refused
    return found


async def is_bonded(address: str, adapter_mac: str | None = None) -> bool | None:
    """True / False from BlueZ's own answer; None when bluetoothctl did not answer (nothing was read)."""
    info = await _btctl(await select_line(adapter_mac) + f"info {address}\nquit\n", timeout=8)
    if info is None:
        return None
    # `Bonded: yes` ONLY (VIGIL-DEEP-ANALYSIS §2D). For LE, `Paired: yes` can be a transient pairing that
    # lacks the stored long-term keys `Bonded` implies — and the bond exists precisely because the strap
    # drops discovery on an unauthenticated link, so treating Paired-without-Bonded as bonded skips the
    # re-pair and the strap keeps dropping. A re-pair is idempotent, so gating strictly costs nothing.
    return "Bonded: yes" in info


async def trusted_flags(addresses, adapter_mac: str | None = None) -> list[str]:
    """The subset of `addresses` whose `Trusted` flag is SET on the adapter — the §2D race state.

    Exists as a startup tripwire (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT §B2): the untrust-after-pair fix
    shipped and production still carried `Trusted: yes` on both Polars, because a mitigation that
    only acts at pair time cannot see a flag leaked before it shipped. A leaked flag arms the
    kernel's own autoconnect, which races bleak for the single ACL slot (br-connection-canceled) —
    and nothing else in the stack ever reads the flag back, so without this check the state is
    invisible until the race bites. One `bluetoothctl info` per address; an unreadable or unknown
    device simply does not appear (absence of evidence, not evidence of untrusted)."""
    out: list[str] = []
    sel = await select_line(adapter_mac)
    for address in addresses:
        try:
            info = await _btctl(sel + f"info {address}\nquit\n", timeout=8)
        except Exception:
            continue  # unreadable ⇒ unknown, never "trusted"; the caller warns only on evidence
        if info is not None and "Trusted: yes" in info:
            out.append(address)
    return out


# The signature of a bond the DEVICE has forgotten while the HOST still believes in it. A Polar accepts
# the connection, then drops it ~1-2 s later during service discovery because it no longer recognises the
# pairing (bleak #1943, "Insufficient Authentication 0x05 on PMD Control write").
# NOTE the spelling: BlueZ emits `org.bluez.Error.AuthenticationFailed` as ONE word, so a
# "authentication failed" pattern never matches it. bond() already relies on the same spelling.
_STALE_BOND_SIGNS = (
    "failed to discover services",
    "insufficient authentication",
    "service discovery has not been performed",
    "not paired",
    "authenticationfailed",
    "authentication failed",
)


def looks_like_a_stale_bond(exc_text: str) -> bool:
    """True when a connect failure is the shape of a one-sided bond rather than a missing/asleep device."""
    t = (exc_text or "").lower()
    return any(m in t for m in _STALE_BOND_SIGNS)


async def ensure_bonded(address: str, adapter_mac: str | None = None, *, force: bool = False) -> bool:
    """Bond only if not already bonded — safe to call before every connect attempt.

    `force=True` re-pairs even when the host thinks it is already bonded. Needed because is_bonded() reads
    `bluetoothctl info`, which is the HOST's view ONLY. A device-side factory reset (Polar Flow offers one)
    wipes the sensor's half while BlueZ still reports `Bonded: yes` — so the fast path returns True forever,
    the strap keeps dropping service discovery, and nothing re-pairs. Observed 2026-07-19: an H10 reset from
    the phone app went permanently unusable, and the only cure was a manual `bluetoothctl remove`.
    Removing the host record first is what makes the re-pair meaningful; pairing over a stale record is a
    no-op."""
    if force:
        await forget(address, adapter_mac)
    elif await is_bonded(address, adapter_mac):
        return True
    return (await bond(address, adapter_mac))["ok"]


async def bond(address: str, adapter_mac: str | None = None) -> dict:
    """Just-Works bond (pair, never trust) in one timed session. Returns {ok, detail}.

    NO `trust` IS EVER SET (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT §B2, 2026-09-05). The old script set
    `trust` ~10 s in and revoked it ~12 s later — and both Polars were measured `Trusted: yes` on the
    capture adapter, the exact §2D race state the untrust exists to prevent: any session death inside
    that window leaked the flag permanently, and nothing ever retro-cleared bonds made before the
    untrust shipped. `trust` was never load-bearing for an OUTGOING Just-Works pair (the agent
    handles confirmation; trust only auto-authorizes INCOMING connections — the kernel-autoconnect
    that races bleak for the single ACL slot, br-connection-canceled). The 9.8 s wait is discovery
    time, unchanged. The final `untrust` stays as RETROFIT cleanup: it clears a flag left by the old
    script, an operator's hand-`trust`, or a vendor tool — idempotent, keeps the bond."""
    script = _adapter_prefix(await bluez_address(adapter_mac)) + [
        (0.5, "agent NoInputNoOutput"),
        (0.5, "default-agent"),
        (0.5, "scan on"),
        (9.8, f"pair {address}"),
        (11.0, "scan off"),
        (0.5, f"untrust {address}"),
        (0.3, "quit"),
    ]
    out = await _delayed_script(script)
    # THE LINE OF OUR DEVICE ONLY (board #23544, B5). The session is open for 20 s, and another device can
    # bond in that time: its `Bonded: yes` line says nothing about this one.
    ok = "Pairing successful" in out or f"Device {address.upper()} Bonded: yes" in out
    if ok:
        detail = "paired"
    elif "AlreadyExists" in out:
        # BlueZ refuses to pair a device that it has a pairing for. That is our goal only when the key is
        # stored, and `info` alone can say so (Tern #23573, B6).
        ok = await is_bonded(address, adapter_mac) is True
        detail = "already-bonded" if ok else "already-exists"
    else:
        detail = "auth-failed" if "AuthenticationFailed" in out else "not-found" if "not available" in out else "failed"
    return {"ok": ok, "detail": detail, "address": address}


async def forget(address: str, adapter_mac: str | None = None) -> dict:
    """Remove BlueZ's record of `address` on this adapter — the bond and the cache. Config is the
    caller's: `/api/forget` also drops the device from config.yaml, `/api/unbond` does not."""
    out = await _btctl(await select_line(adapter_mac) + f"remove {address}\nquit\n")
    if out is None:
        return {"ok": False, "address": address, "detail": "bluetoothctl did not answer"}
    return {"ok": ("Device has been removed" in out) or ("removed" in out.lower()), "address": address}


# CLI: python bonding.py scan|bond|forget [address] [--adapter MAC]
if __name__ == "__main__":
    import argparse, json, sys

    ap = argparse.ArgumentParser()
    ap.add_argument("action", choices=["scan", "bond", "forget"])
    ap.add_argument("address", nargs="?")
    ap.add_argument("--adapter")
    a = ap.parse_args()

    async def go():
        if a.action == "scan":
            return [asdict(x) for x in await scan(a.adapter)]
        if not a.address:
            sys.exit("address required for bond/forget")
        return await (bond if a.action == "bond" else forget)(a.address, a.adapter)

    print(json.dumps(asyncio.run(go()), indent=2))
