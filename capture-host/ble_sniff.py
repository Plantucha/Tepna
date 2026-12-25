# tepna-capture — ble_sniff.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Read an nRF Sniffer pcap and say what BLE traffic it ACTUALLY contains.
#
# WHY THIS EXISTS. On 2026-09-04 six sniffer captures were analysed with throwaway inline Python,
# once per question, and the throwaway got it wrong twice in ways that mattered:
#
#   1. `tshark -r <file>` printed nothing and was read as "the capture is empty". It was a PERMISSION
#      error; the file held 10850 packets. A count of zero and a refusal to look are the same output.
#   2. A crude "is this packet type 5?" scan reported 21 CONNECT_INDs where a correct parse found 4,
#      because it matched the advertising access address anywhere in the record instead of anchoring
#      the header to it.
#
# Both are this repo's dominant defect — a check that ran, examined nothing (or the wrong thing) and
# reported success. So the parse lives here, with tests, instead of being retyped per question.
#
# And then this module committed the same defect a third time (VIGIL-BLUETOOTH-ADAPTERS-2026-09-05
# F1/F2, measured on the box):
#
#   3. It never read the nRF pseudo-header's CRC flag, so 14 % of the overnight capture's records —
#      bit-flip noise — entered every counter. It reported 262 CONNECT_INDs; tshark with crcok==1
#      found 12. And it reported no time span, so a capture whose sniffer died 2 h into a 7.4 h
#      window read as "the night" by file mtime. Both are now first-class: CRC-bad records are
#      counted and EXCLUDED (stated in the report, even at zero), and the report opens with the
#      first->last packet span in UTC.
#
# WHAT IT ANSWERS. The question a sniffer capture exists to answer is almost never "how many packets"
# — it is "did we capture a CONNECTION, i.e. is there GATT in here?" A BLE sniffer can only follow a
# link if it caught the CONNECT_IND that opened it, so a capture can be enormous and still contain
# nothing but advertising. `summarise()` reports the data-channel count FIRST and `format_report()`
# states it as an explicit verdict with its reason, never as a silent absence.
#
# NIGHTLY AUDIT (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT-2026-09-05 D3). `tepna-sniff.sh` records an
# N-minute all-advertising capture every night and hands it here with `--expect-seconds`, `--config`
# and `--adapters`. `audit()` then answers the two questions D1 answered once by hand: did the sniffer
# actually run the window (F2's 2-h-of-7.4-h capture would fail it), and did any initiator that is
# NOT one of our adapters open a link to one of OUR devices (C1's impostor, measured on air rather
# than inferred). A failed audit exits 3 so the oneshot unit lands in `systemctl --failed` — the one
# place a box nobody logs into makes a finding visible.

from __future__ import annotations

import json
import struct
import sys
from collections import Counter
from datetime import datetime, timezone

import verdict as VD

#: Advertising-channel access address (BLE core spec) — constant on every advertising PDU.
ADV_ACCESS_ADDRESS = bytes.fromhex("d6be898e")

_PCAP_GLOBAL_HEADER_LEN = 24
_PCAP_RECORD_HEADER_LEN = 16
_ADDR_LEN = 6

#: Advertising PDU types, low nibble of the header's first octet (BLE 5.x).
PDU_NAMES = {
    0x0: "ADV_IND",
    0x1: "ADV_DIRECT_IND",
    0x2: "ADV_NONCONN_IND",
    0x3: "SCAN_REQ",
    0x4: "SCAN_RSP",
    0x5: "CONNECT_IND",
    0x6: "ADV_SCAN_IND",
    0x7: "ADV_EXT_IND",
    0x8: "AUX_CONNECT_RSP",
}

CONNECT_IND = 0x5

#: The PDU types whose body opens with the address of the advertiser. SCAN_REQ opens with the address of
#: the scanner. ADV_EXT_IND and AUX_CONNECT_RSP open with an extended header.
_ADVERTISER_FIRST = (0x0, 0x1, 0x2, 0x4, 0x6)

#: The packet ids that carry a radio packet, for each protocol version of the sniffer. Version 2 has one
#: id for both channels, and the access address separates them. Version 3 gives id 2 to an
#: advertising-channel packet and id 6 to a data-channel packet, so there the id separates them.
_NRF_PACKET_IDS = {2: (6,), 3: (2, 6)}
_NRF_V3_ADVERTISING = 2
#: The radio packet starts here: 7 octets of prefix, then 10 octets of payload header. It opens with the
#: access address (4 octets) and the PDU header (2 octets). Fewer octets than that hold no packet.
_NRF_RADIO_AT = 17
_RADIO_MIN_LEN = 6
#: Bits 4 to 6 of the flags octet name the PHY: 0 is 1M, 1 is 2M, 2 is coded.
_NRF_PHY_CODED = 2


class SniffError(Exception):
    """The capture cannot be read as a pcap. Raised rather than returning a short count.

    A truncated file that yields 900 of its 1000 packets is indistinguishable from a 900-packet
    file unless the shortfall is raised, and 'fewer packets than expected' is precisely the
    conclusion a sniffer analysis must never reach silently.
    """


def mac(raw: bytes) -> str:
    """Wire order (little-endian) -> the printed MAC. `29e0ddccbbaa` -> `AA:BB:CC:DD:E0:29`."""
    return ":".join("%02X" % b for b in reversed(raw))


def iter_records(data: bytes):
    """Yield each record as `(ts, payload)` — ts in epoch seconds (float). Raises SniffError on a
    truncated or headerless file."""
    if len(data) < _PCAP_GLOBAL_HEADER_LEN:
        raise SniffError(
            "not a pcap: %d bytes, need at least %d for the global header" % (len(data), _PCAP_GLOBAL_HEADER_LEN)
        )
    off = _PCAP_GLOBAL_HEADER_LEN
    while off < len(data):
        if off + _PCAP_RECORD_HEADER_LEN > len(data):
            raise SniffError("truncated record header at byte %d" % off)
        ts_sec, ts_usec, caplen = struct.unpack_from("<III", data, off)
        off += _PCAP_RECORD_HEADER_LEN
        if off + caplen > len(data):
            raise SniffError(
                "truncated packet at byte %d: header claims %d bytes, %d remain" % (off, caplen, len(data) - off)
            )
        yield ts_sec + ts_usec / 1e6, data[off : off + caplen]
        off += caplen


def iter_packets(data: bytes):
    """Yield each record's payload bytes (the pre-span contract; `iter_records` adds the time)."""
    for _, pkt in iter_records(data):
        yield pkt


def crc_ok(pkt: bytes) -> bool | None:
    """The nRF pseudo-header's CRC verdict: True/False, or None when the record does not parse as
    an nRF Sniffer packet record (protocol version 2 or 3) and therefore carries no CRC claim to read.

    The layout was derived from a real capture and verified against tshark on all 20,824 of its
    records (the crc-bad count matched exactly): a 7-byte prefix — board id, LE16 payload length,
    protocol version 2, LE16 packet counter, packet id 6 (EVENT) — then a payload header whose
    second octet is the flags, bit0 = CRC-ok. Version 3 has the same prefix and the same flags octet,
    and one more packet id (`_NRF_PACKET_IDS`). That part comes from the public Wireshark dissector
    (`packet-nordic_ble.c`): no version 3 capture of the dongle is known. All three header facts are
    checked, payload length included, so a foreign pcap whose bytes merely resemble the prefix keeps its records: a
    misread flags octet must discard nothing (the near-miss is tested per field).

    A good flag on a record with no radio packet in it claims nothing, so the answer is None too. Three
    such records gave the verdict PASS (Wren, 2026-12-24). A bad flag stays False without a packet."""
    if len(pkt) < 11 or pkt[6] not in _NRF_PACKET_IDS.get(pkt[3], ()):
        return None
    if struct.unpack_from("<H", pkt, 1)[0] != len(pkt) - 7:
        return None
    if not pkt[8] & 0x01:
        return False
    return True if len(pkt) >= _NRF_RADIO_AT + _RADIO_MIN_LEN else None


def _advertising_at(pkt: bytes, claim: bool | None) -> int | None:
    """The offset of the advertising access address, or None when the packet does not open with it.

    With a CRC claim the place is fixed, so the same four octets inside a data payload are payload. A
    record with no claim has no known header, and there the first occurrence is all that can be read."""
    if claim is None:
        at = pkt.find(ADV_ACCESS_ADDRESS)
        return None if at < 0 else at
    return _NRF_RADIO_AT if pkt.startswith(ADV_ACCESS_ADDRESS, _NRF_RADIO_AT) else None


def _pdu_header_at(pkt: bytes, at: int, claim: bool | None) -> int:
    """The offset of the PDU header behind the access address at `at`.

    On the coded PHY one octet, the coding indicator, stands between the two. Read as the header, it hid
    each AUX_CONNECT_REQ of an extended advertising link. The layout comes from the library of the sniffer
    itself (`SnifferAPI/Packet.py`, `readFlags` and `extractFormat`): no coded capture of the dongle is
    known. A record with no claim has no flags octet that can be read, so there the PHY is not known."""
    coded = claim is not None and (pkt[8] >> 4) & 0x07 == _NRF_PHY_CODED
    return at + len(ADV_ACCESS_ADDRESS) + (1 if coded else 0)


def summarise(data: bytes, follow: str | None = None) -> dict:
    """Classify every packet. `follow` is a MAC to single out (the device we meant to follow).

    A packet carrying the advertising access address is an advertising-channel PDU; any other record
    with a GOOD CRC was captured on a data channel, which is where GATT lives. That is the whole
    discriminator, and it is why `data_channel` is the number to read first.

    A record with neither the address nor a CRC claim is `unclassified`: nothing in it says that it is
    a radio packet, so it is no witness for a connection. Three stray bytes gave a PASS before.
    """
    total = adv = data_channel = crc_bad = no_crc_claim = unclassified = 0
    span: tuple[float, float] | None = None
    pdus: Counter = Counter()
    advertisers: Counter = Counter()
    connects: list[tuple[str, str]] = []
    want = follow.upper() if follow else None

    for ts, pkt in iter_records(data):
        total += 1
        # min/max, not first/last-seen: the span exists to expose a capture that died early, and a
        # writer that flushed out of order must not be able to shrink it. CRC-bad records still
        # extend it — a corrupted record is still a record in time.
        span = (ts, ts) if span is None else (min(span[0], ts), max(span[1], ts))
        crc = crc_ok(pkt)
        if crc is False:
            # A failed CRC means the BYTES are noise — excluding the record from every content
            # counter is the fix for the 262-vs-12 CONNECT_IND over-count. `None` (no nRF header)
            # is not `False`: a record with no CRC claim is counted on its own, never guessed at.
            crc_bad += 1
            continue
        if crc is None:
            no_crc_claim += 1
        at = _advertising_at(pkt, crc)
        if crc and pkt[3] == 3:
            # The id decides. Periodic advertising has an access address of its own, so on version 3 a
            # packet without the advertising address is not yet a data packet.
            on_data = pkt[6] != _NRF_V3_ADVERTISING
        else:
            on_data = at is None
        if on_data:
            if crc is None:
                unclassified += 1
            else:
                data_channel += 1
            continue
        adv += 1
        if at is None:
            continue
        # Only the PDU-type octet is read, so only its presence is required. Slicing the full
        # 2-octet header and checking `len(...) < 2` looked more careful and was not: the length
        # octet was never used, so a bound over it asserted nothing.
        head = _pdu_header_at(pkt, at, crc)
        if head >= len(pkt):
            continue
        pdu = pkt[head] & 0x0F
        pdus[pdu] += 1
        body = pkt[head + 2 :]
        if pdu == CONNECT_IND:
            if len(body) >= 2 * _ADDR_LEN:
                connects.append((mac(body[:_ADDR_LEN]), mac(body[_ADDR_LEN : 2 * _ADDR_LEN])))
        elif pdu in _ADVERTISER_FIRST and len(body) >= _ADDR_LEN:
            advertisers[mac(body[:_ADDR_LEN])] += 1

    # With no device to follow, `want` is None, and no address equals it: both counts are then 0.
    followed = sum(1 for _, advertiser in connects if advertiser == want)
    return {
        "total": total,
        "crc_bad": crc_bad,
        "no_crc_claim": no_crc_claim,
        "unclassified": unclassified,
        "first_ts": None if span is None else span[0],
        "last_ts": None if span is None else span[1],
        "duration_s": None if span is None else span[1] - span[0],
        "adv_channel": adv,
        "data_channel": data_channel,
        "pdus": dict(pdus),
        "advertisers": dict(advertisers),
        "connects": connects,
        "follow": want,
        "follow_adv_packets": advertisers[want],
        "follow_connects": followed,
    }


# ── tepna.verdict/1 — the VERDICT line as ONE object (VERDICT-CONTRACT wave 2) ───────────────────
# The rule is the one `_verdict` has always applied: a data-channel packet is the only witness that a
# connection was followed, so PASS ⇔ data_channel ≥ 1, and only a record with a good CRC is one. The
# population is the records the capture carried: CRC-bad records are EXCLUDED (their bytes are noise —
# the 262-vs-12 over-count above), and so are the records with no CRC claim and no advertising address.
# Everything else was classified. A capture that classified no record examined nothing: NOT_RUN, never
# a FAIL that reads like "the ring was silent". That holds for an empty capture AND for one whose every
# record failed CRC, because both reach `checked: 0` (Shrike BS-1, 2026-11-28). With no data packet and
# at least one record that nothing could classify, the answer is UNKNOWN: that record can be the witness.
VERDICT_GATE = "ble-sniff-follow"
VERDICT_CRITERION = {"name": "data_channel_packets", "threshold": 1, "unit": "packets", "direction": "gte"}


def nothing_classified(s: dict) -> str | None:
    """PURE over `summarise()`'s dict: why the capture classified no record, or None when it classified
    one or more. The verdict object and the nightly audit both ask it, so they cannot disagree."""
    if s["adv_channel"] + s["data_channel"]:
        return None
    if not s["total"]:
        return "the capture carried 0 records — nothing was classified"
    if not s["unclassified"]:
        return f"all {s['total']} records failed CRC — nothing was classified"
    return (
        f"{s['crc_bad']} of {s['total']} records failed CRC and {s['unclassified']} carry no CRC "
        "claim and no advertising address — nothing was classified"
    )


def verdict_object(s: dict, path: str = "<capture>") -> dict:
    """PURE over `summarise()`'s dict: PASS a link was followed · FAIL no data channel (the prose
    `_verdict` lines are the reason, joined) · UNKNOWN no data channel, and records that nothing could
    classify · NOT_RUN the capture classified zero records."""
    result = {
        k: s[k]
        for k in (
            "total",
            "crc_bad",
            "no_crc_claim",
            "unclassified",
            "adv_channel",
            "data_channel",
            "follow",
            "follow_adv_packets",
            "follow_connects",
        )
    }
    excluded = s["crc_bad"] + s["unclassified"]
    pop = {"checked": s["total"] - excluded, "eligible": s["total"], "excluded": excluded}
    nothing = nothing_classified(s)
    if nothing is not None:
        return VD.make(
            gate=VERDICT_GATE,
            status="NOT_RUN",
            population=pop,
            criterion=VERDICT_CRITERION,
            result=None,
            evidence=["capture-host/ble_sniff.py", path],
            reason=nothing,
            tool="capture-host/ble_sniff.py",
        )
    lines = _verdict(s)
    status = "PASS" if s["data_channel"] else "UNKNOWN" if s["unclassified"] else "FAIL"
    return VD.make(
        gate=VERDICT_GATE,
        status=status,
        population=pop,
        criterion=VERDICT_CRITERION,
        result=result,
        evidence=["capture-host/ble_sniff.py", path],
        reason=None if status == "PASS" else " ".join(ln.strip() for ln in lines),
        tool="capture-host/ble_sniff.py",
    )


def verdict_sample() -> dict:
    """The object the adoption gate reads (`--verdict-sample`): a synthetic summary, no capture file."""
    return verdict_object(
        {
            "total": 3,
            "crc_bad": 1,
            "no_crc_claim": 0,
            "unclassified": 0,
            "adv_channel": 1,
            "data_channel": 1,
            "follow": None,
            "follow_adv_packets": 0,
            "follow_connects": 0,
        },
        "<synthetic summary>",
    )


# ── an ABSENT INSTRUMENT is an absence, never a silent night ──────────────────────────────────────
# `tepna-sniff.sh` exits 5 when no sniffer enumerates and 6 when the extcap is absent for the user.
# Before 2026-12-12 such a night left one journal line and no record, so a reader weeks later could
# not tell an absent sniffer from a night nobody scheduled. `--absent <reason>` writes the NOT_RUN
# verdict for those two branches: the audit examined nothing, so `eligible` is 0 and `checked` is 0.
# The reason set is CLOSED (CLAUDE.md §∅ asks for a named reason, never a borrowed one).
ABSENT_REASONS = {
    "no-sniffer-on-bus": "no nRF Sniffer enumerated on the bus — the audit examined nothing",
    "extcap-missing": "the nRF Sniffer extcap is absent for this user — the audit examined nothing",
}


def absent_verdict(reason: str) -> dict:
    """NOT_RUN over an absent instrument. The population is empty, not zeroed: nothing was eligible."""
    return VD.make(
        gate=VERDICT_GATE,
        status="NOT_RUN",
        population={"checked": 0, "eligible": 0, "excluded": 0},
        criterion=VERDICT_CRITERION,
        result=None,
        evidence=["capture-host/ble_sniff.py", "capture-host/tepna-sniff.sh"],
        reason=ABSENT_REASONS[reason],
        tool="capture-host/ble_sniff.py",
    )


def _verdict(s: dict) -> list[str]:
    """The headline. Says what is absent, and why, rather than omitting it."""
    if s["data_channel"]:
        return ["VERDICT: %d data-channel packet(s) — a connection WAS followed; GATT is present." % s["data_channel"]]
    if s["unclassified"]:
        lines = [
            "VERDICT: UNKNOWN — 0 data-channel packets in the records that this tool can classify.",
            "  %d record(s) carry no CRC claim and no advertising address. Each one can be a data packet"
            % s["unclassified"],
            "  from another tool or another sniffer version, so a followed connection is not excluded.",
        ]
        if s["follow"]:
            # The two counts, and no cause: an unread record can also be a CONNECT_IND or an advertisement.
            lines.append(
                "  The records that it can classify hold %d CONNECT_IND(s) for %s and %d advertisement(s) of it."
                % (s["follow_connects"], s["follow"], s["follow_adv_packets"])
            )
        return lines
    lines = ["VERDICT: 0 data-channel packets — NO connection was followed, so there is no GATT here."]
    if s["follow"]:
        if s["follow_connects"]:
            lines.append(
                "  %d CONNECT_IND(s) targeted %s but no data channel followed — the sniffer"
                % (s["follow_connects"], s["follow"])
            )
            lines.append("  saw the link open and did not track it (wrong PHY, or it lost the hop).")
        elif s["follow_adv_packets"]:
            lines.append(
                "  %s advertised %d time(s) and nothing connected to it during this capture."
                % (s["follow"], s["follow_adv_packets"])
            )
            lines.append("  A sniffer can only follow a link it sees OPEN: capture across a fresh connect.")
        else:
            lines.append("  %s was never seen advertising — wrong address, out of range, or already" % s["follow"])
            lines.append("  connected (a connected peripheral stops advertising).")
    return lines


def _utc(ts: float) -> str:
    """Epoch seconds -> `2026-09-05T13:13:43Z`. UTC always (Clock Contract: display via UTC), so
    the same capture prints the same span on any machine."""
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def format_report(s: dict) -> str:
    out = list(_verdict(s))
    out.append("")
    if s["duration_s"] is None:
        out.append("capture span      : no packets")
    else:
        # The line that would have exposed F2: a 7.4 h-by-mtime file whose packets span 2 h.
        out.append("capture span      : %.1f s (%s -> %s)" % (s["duration_s"], _utc(s["first_ts"]), _utc(s["last_ts"])))
    out.append("packets           : %d" % s["total"])
    # Stated even at zero: an absent line and a zero are different facts (CLAUDE.md §4b).
    out.append("  crc-bad excluded: %d" % s["crc_bad"])
    out.append("  no crc claim    : %d (%d not classified)" % (s["no_crc_claim"], s["unclassified"]))
    out.append("  advertising-ch  : %d" % s["adv_channel"])
    out.append("  data-channel    : %d" % s["data_channel"])
    if s["pdus"]:
        out.append("PDU types:")
        for pdu, n in sorted(s["pdus"].items(), key=lambda kv: -kv[1]):
            out.append("  %-16s %d" % (PDU_NAMES.get(pdu, "reserved-0x%X" % pdu), n))
    out.append("CONNECT_IND: %d" % len(s["connects"]))
    for initiator, advertiser in s["connects"]:
        star = "  <-- followed device" if advertiser == s["follow"] else ""
        out.append("  %s -> %s%s" % (initiator, advertiser, star))
    if s["advertisers"]:
        out.append("top advertisers:")
        for addr, n in sorted(s["advertisers"].items(), key=lambda kv: -kv[1])[:8]:
            star = "  <-- followed device" if addr == s["follow"] else ""
            out.append("  %s %d%s" % (addr, n, star))
    return "\n".join(out)


#: A capture shorter than this fraction of the requested window is a sniffer that died early.
#: 0.8, not 0.95: the extcap spends its first seconds on firmware handshake + the SIGINT teardown
#: closes the file a little before the timeout, so a healthy 600 s run spans ~590 s; 2 h of 7.4 h
#: (F2) is 0.27. Anything between is a real shortfall worth a red.
WINDOW_MIN_FRACTION = 0.8

#: …but ONLY when the capture process did not survive its window. Measured on vigil 2026-09-06, by
#: running this audit against a real 900 s chunk before the timer was installed: coverage 0.49, and
#: 0.41-0.51 across a night of them. That is what this HARDWARE produces — the extcap pegs a core and
#: runs at ~0.4x real time — so gating a full-window run at 0.8 means a FAILED audit every single
#: night on a known limit, which is the fastest way to teach an operator to skip the line. The check
#: exists to catch a capture that did not RUN; it must not red on one that ran and could not keep up.
#: So a full-window run is judged against this floor instead: below it the window is so thin that a
#: "no foreign connects" verdict means nothing and the run is worthless, which IS worth a red.
#: Between the floor and WINDOW_MIN_FRACTION the coverage line states the shortfall and the audit
#: passes on it — the number is published on every run precisely so that pass is readable.
COVERAGE_FLOOR = 0.25


def _macs(csv: str | None) -> set[str]:
    return {m.strip().upper() for m in (csv or "").split(",") if m.strip()}


def device_addresses(config_path: str) -> set[str]:
    """Every `address:` under `devices:` in a capture-host config.yaml, upper-cased. Only the
    addresses: a config carries bond keys and passwords the audit has no business reading twice.

    A config that cannot be read as one is a ValueError, which `main` answers. An empty set there would call
    each device of this box a foreign one. The text never quotes the file, for the same keys."""
    import yaml  # noqa: PLC0415 — the standalone report path must not need yaml

    with open(config_path, encoding="utf-8") as fh:
        try:
            cfg = yaml.safe_load(fh) or {}
        except yaml.YAMLError as exc:
            mark = getattr(exc, "problem_mark", None)
            where = "" if mark is None else " at line %d" % (mark.line + 1)
            raise ValueError("the config is not readable as YAML%s" % where) from None
    devices = (cfg.get("devices") or []) if isinstance(cfg, dict) else None
    if not isinstance(devices, list) or not all(isinstance(dev or {}, dict) for dev in devices):
        raise ValueError("the config holds no list of devices")
    out: set[str] = set()
    for dev in devices:
        addr = (dev or {}).get("address")
        if addr:
            out.add(str(addr).strip().upper())
    return out


def audit(
    s: dict, expect_s: float | None, ours: set[str], adapters: set[str], ran_full_window: bool | None = None
) -> dict:
    """The nightly verdict, pure. `ours` = our devices' MACs, `adapters` = our own radios' MACs.

    A CONNECT_IND to one of OUR devices from an initiator that is not one of OUR adapters is a
    foreign connect — the impostor/attacker shape C1 cannot see from the daemon's side. With an
    EMPTY adapter list every connect to our devices is unattributable and therefore reported as
    foreign: the honest reading of "we could not check", never a silent pass. With an EMPTY device
    list there is no connect to look for, so that audit is a problem too, and it says why.

    `ran_full_window` says whether the CAPTURE PROCESS survived to the end of its window — the caller
    knows, because `timeout` exits 124 exactly when it ended the run on schedule. It changes no
    verdict (a short span fails either way) but it decides which FAULT the operator is sent after,
    and the two are nothing alike:

      * the process ended EARLY ⇒ "the sniffer died N s early": a crash, a LockedException, an unplug.
      * the process ran the FULL window ⇒ **it fell behind real time.** Measured on vigil 2026-09-06:
        the Nordic extcap pegs one core at 101 %, processes air at ~0.4x real time, and its newest
        packet advanced 44 s in 110 s of wall clock. A 900 s window then yields ~360 s of packets and
        the missing 60 % is ALWAYS THE END — a systematic blind spot, not sampling. An
        un-instrumented sniffer in busy RF captures the first 40 % of every window and reports
        nothing wrong; turning that into a red is the whole reason this check exists.

    Calling the second case "died early" names a fault that did not happen and hides one that did, so
    the discriminator is passed in rather than guessed from the bytes."""
    problems: list[str] = []
    span = s["duration_s"]
    window = None
    if expect_s is not None:
        short = "captured %.1f s of %.0f s expected" % (span or 0.0, expect_s)
        missing = expect_s - (span or 0.0)
        if span is None:
            window = "no packets at all in a %.0f s window" % expect_s
        elif ran_full_window and span < COVERAGE_FLOOR * expect_s:
            # Ran its window and still returned almost nothing: the sniffer is not merely behind, it
            # is contributing too little for any verdict to rest on.
            window = (
                "%s — the capture ran the whole window and still covered under %.0f %% of it, "
                "so no verdict here is worth anything" % (short, COVERAGE_FLOOR * 100)
            )
        elif ran_full_window:
            # THE KNOWN REGIME on this hardware, and deliberately NOT a problem: the process lived its
            # window and fell behind real time. Stated, never silent — the coverage line carries it —
            # but it does not red, because a red every night on a hardware limit is a red nobody reads.
            window = (
                "%s — the capture ran the whole window, so the sniffer FELL BEHIND real time; "
                "the missing %.0f s is the END of the window. Not a failure: this is what this "
                "hardware does." % (short, missing)
            )
        elif span < WINDOW_MIN_FRACTION * expect_s:
            window = "%s — %s" % (
                short,
                ("the sniffer died %.0f s early" % missing)
                if ran_full_window is False
                else (
                    "%.0f s are missing, and this invocation did not say whether the capture process "
                    "survived its window — so whether it DIED or fell BEHIND is unknown here (the unit "
                    "passes --ran-full-window when `timeout` ended it on schedule)" % missing
                ),
            )
        if window and not (ran_full_window and span is not None and span >= COVERAGE_FLOOR * expect_s):
            problems.append("window: " + window)
    # The span counts every record, also a record that failed CRC, so a full window does not say that a
    # record was read. With no classified record "0 foreign connects" was not examined, and the audit
    # said OK beside a NOT_RUN verdict (Wren, 2026-12-24). An empty capture with a window has that line.
    nothing = nothing_classified(s)
    if nothing is not None and not (window and span is None):
        problems.append("records: " + nothing)
    if not ours:
        problems.append("devices: the config names no device, so the audit cannot find a foreign connect")
    foreign = [(i, a) for i, a in s["connects"] if a in ours and i not in adapters]
    if foreign:
        problems.append("%d foreign connect(s) to our devices" % len(foreign))
    heard = {a for a in ours if a in s["advertisers"] or any(adv == a for _, adv in s["connects"])}
    # COVERAGE, published whether or not the window check passed. A clean foreign-connect verdict
    # means far less at cover=0.5 than at cover=1.0, and nothing else in this output lets the reader
    # infer which they are holding (measured on vigil 2026-09-06: 0.41 unfiltered, 0.51 with an
    # RSSI filter — this rig's normal state, not an incident).
    cover = (span / expect_s) if (expect_s and span is not None) else None
    return {
        "expect_s": expect_s,
        "cover": cover,
        "window": window,
        "foreign": foreign,
        "examined": nothing is None,
        "unclassified": s["unclassified"],
        "total": s["total"],
        "ours": sorted(ours),
        "adapters": sorted(adapters),
        "heard": sorted(heard),
        "problems": problems,
        "ok": not problems,
    }


def format_audit(a: dict) -> str:
    """Appended below the report. Every line states a count, even at zero (CLAUDE.md §4b)."""
    out = ["", "AIR AUDIT: " + ("OK" if a["ok"] else "FAILED — " + "; ".join(a["problems"]))]
    if a["expect_s"] is not None:
        # The fraction is stated on EVERY run, passing or failing — same rule as `foreign connects: 0`.
        # A verdict of "no foreign connects" is worth what its coverage is worth, and a reader who is
        # not told the coverage will read a half-captured window as the night.
        out.append(
            "  coverage        : %s of %.0f s requested"
            % (
                "%.2f (%.1f s)" % (a["cover"], a["cover"] * a["expect_s"])
                if a["cover"] is not None
                else "no packets at all",
                a["expect_s"],
            )
        )
        out.append("  window          : %s" % (a["window"] or "span covers the requested window"))
    out.append("  our devices     : %d configured, %d heard on air" % (len(a["ours"]), len(a["heard"])))
    for m in a["heard"]:
        out.append("    heard %s" % m)
    if not a["adapters"]:
        out.append("  our adapters    : NONE listed — every connect to our devices counts as foreign")
    else:
        out.append("  our adapters    : %s" % ", ".join(a["adapters"]))
    # The count holds for the classified records only: a record that nothing classified can be a CONNECT_IND
    # (Dipper, #21257 N2). So its count stands beside the statement, also at zero.
    out.append(
        "  foreign connects: %s"
        % (
            "%d (%d of %d records not classified)" % (len(a["foreign"]), a["unclassified"], a["total"])
            if a["examined"] and a["ours"]
            else "not examined, " + ("no record was classified" if a["ours"] else "no device to check")
        )
    )
    for initiator, advertiser in a["foreign"]:
        out.append("    %s -> %s  <-- NOT one of our adapters" % (initiator, advertiser))
    return "\n".join(out)


def _parse_argv(argv: list[str]) -> tuple[str, str | None, float | None, set[str], set[str], bool | None] | None:
    """`<pcap> [MAC] [--expect-seconds N] [--config path] [--ours A,B] [--adapters A,B]
    [--ran-full-window | --exited-early]`.
    Hand-rolled so the two-positional form the 2026-09-04 workflow uses stays byte-identical."""
    pos: list[str] = []
    expect: float | None = None
    ours: set[str] = set()
    adapters: set[str] = set()
    # None, NOT False: absent knowledge is not the claim "it exited early". A default of False made
    # `main()` report "the sniffer died 457 s early" for a hand run on a capture that had run its
    # whole window (measured on the box 2026-09-06) — a cause asserted from an option nobody passed.
    ran_full: bool | None = None
    it = iter(argv)
    for arg in it:
        if arg == "--expect-seconds":
            expect = float(next(it))
        elif arg == "--config":
            ours |= device_addresses(next(it))
        elif arg == "--ours":
            ours |= _macs(next(it))
        elif arg == "--adapters":
            adapters |= _macs(next(it))
        elif arg == "--ran-full-window":
            # The CALLER knows this and the pcap does not: `timeout` exits 124 when it ended the
            # capture on schedule. Without it a CPU-starved sniffer is reported as one that crashed.
            ran_full = True
        elif arg == "--exited-early":
            # The other half of the same knowledge, and it must be SAID rather than inferred from the
            # absence of its sibling: only a caller that watched the process exit can claim this.
            ran_full = False
        else:
            pos.append(arg)
    if not pos or len(pos) > 2:
        return None
    return pos[0], (pos[1] if len(pos) > 1 else None), expect, ours, adapters, ran_full


def main(argv: list[str]) -> int:
    if argv == ["--verdict-sample"]:
        print(json.dumps(verdict_sample(), indent=1))
        return 0
    if len(argv) == 2 and argv[0] == "--absent":
        if argv[1] not in ABSENT_REASONS:
            print("ble_sniff: unknown --absent reason %r" % (argv[1],), file=sys.stderr)
            return 2
        print(json.dumps(absent_verdict(argv[1])))
        return 0
    try:
        parsed = _parse_argv(argv)
    except (StopIteration, ValueError, OSError) as exc:
        print("ble_sniff: bad arguments: %r" % (exc,), file=sys.stderr)
        return 2
    if parsed is None:
        print(
            "usage: ble_sniff.py <capture.pcap> [MAC-to-follow] [--expect-seconds N] "
            "[--config config.yaml] [--ours A,B] [--adapters A,B] "
            "[--ran-full-window | --exited-early]",
            file=sys.stderr,
        )
        return 2
    path, follow, expect, ours, adapters, ran_full = parsed
    try:
        with open(path, "rb") as fh:
            data = fh.read()
        s = summarise(data, follow)
    except (OSError, SniffError) as exc:
        # Loudly, and named. A capture that could not be READ must never print like an empty one.
        print("ble_sniff: cannot read %s: %s" % (path, exc), file=sys.stderr)
        return 1
    print(format_report(s))
    # One line, the object, after the prose — the verdict a machine reads (VERDICT-CONTRACT §1).
    print(json.dumps(verdict_object(s, path)))
    if expect is None and not ours and not adapters:
        return 0
    a = audit(s, expect, ours, adapters, ran_full_window=ran_full)
    print(format_audit(a))
    return 0 if a["ok"] else 3


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main(sys.argv[1:]))
