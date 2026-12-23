# tepna-capture — probe_oxyii_0x03.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Measure the cmd=0x03 LIVE_SAMPLES_A record rate on a WORN ring, to settle
# O2RING-RAW-DUAL-WAVELENGTH-FOLLOWUPS §7.4 — is channel A 112.9 Hz, or the 125.000 Hz the ADC
# nominally runs at? A 10 % difference, so a few minutes separates them statistically.
#
# WHY A PROBE AND NOT AN ANALYSIS. When the question was asked, the answer could not be read off bytes
# already on disk, and the reason was structural: **0x03 was never captured.** `capture.py` polled 0x04
# (vitals) and 0x05 (ppg2w) only, so no `*_PPG2W.txt`, no OXYFRAME row and no stored `.dat` held a
# single 0x03 record, and a worn session was the only source. That is what this probe was built for,
# and it is the instrument the §7.4 answer came off.
#
# ⚠️ THAT PARAGRAPH IS NOW HISTORY, and the correction is the point of writing it down: **#2282 wired
# 0x03 into the daemon** as the opt-in `pletha` stream, so a new night CAN carry 0x03 — but only where
# the ring's `streams:` names `pletha`, which is off unless the owner enabled it, and no recording made
# before #2282 has a byte of it either way. So the probe stays the instrument for a fresh measurement
# on a ring whose config does not carry the stream, and for any question the writer's own decoding
# would beg. Check `config.yaml` before assuming a night answers you.
#
# ⚠️ THE TRAP THIS PROBE EXISTS TO AVOID, and it has already cost this project months on the sibling
# opcode: **if the device fills its buffer faster than the host drains it, every reply pins at the cap
# and the "rate" you compute is `cap ÷ poll period` — a property of the POLLING, not the device.** On
# 0x05 that made the rate read ~100 Hz until #1596, with 282 402 of 284 420 buffers pinned at the
# 102-record cap across 39 files. Here the cap is 250 records, so:
#   * poll fast (default 5 Hz) so counts sit well under the cap;
#   * log the declared count for EVERY reply;
#   * compute the rate over UNSATURATED replies only, and report the saturated fraction beside it.
# A run with any saturated replies is a run whose rate is suspect, and this probe says so out loud
# rather than printing a confident number.
#
# READ-ONLY. 0x03 is a read; nothing here writes device state, and nothing goes near the gated
# 0xE3/0xEE resets. The ring must be WORN — an unworn ring reports no optical records.
#
#   The O2Ring holds ONE BLE link, so the capture daemon must not hold it. Use the DEADMAN-TIMED
#   helper, never a bare `systemctl stop` — the helper restarts the daemon on its own timer, so a
#   probe run that dies, hangs or loses its terminal cannot leave the box not recording overnight:
#     sudo -n /usr/local/lib/tepna/tepna-restart.sh stop 20     # minutes; auto-restart after
#     python probe_oxyii_0x03.py --seconds 600
#     sudo -n /usr/local/lib/tepna/tepna-restart.sh restart     # or just let the deadman timer fire
from __future__ import annotations

import argparse
import asyncio
import json
import math
import statistics
import struct
import time

import oxy_presence
import oxyii
import verdict as VD

try:
    from bleak import BleakClient, BleakScanner
except ImportError:  # no radio stack (the adoption gate's runner): the pure halves still import
    BleakClient = BleakScanner = None  # type: ignore[assignment,misc]

OP_SAMPLES_A = 0x03
#: Same shape as RT_PPG_ARG — the 0x05 sibling takes (0x07, 0x01); 0x03 is documented as taking the
#: same two-byte "give me the buffer" argument. If the ring answers empty for every poll, try `--arg`
#: before concluding the opcode is unsupported: an empty reply and a wrong argument look identical.
SAMPLES_A_ARG = bytes([0x07, 0x01])
REC_CAP = 250  # §4: u16 count at [4:6], capped at 250 records per reply
HDR = 6  # 6-byte header before the 8-bit sample body
#: The inserted beat marker. On 0x04 §7.3 MEASURED it as exactly ONE ROW PER BEAT (ratio 0.986-0.996
#: over 7 worn sessions, modal gap = 125 x 60/PR + 1), and the same value appears on 0x03 (372
#: occurrences, "100 % isolated"). It is a MARKER, not a sample: counting it as one inflates the rate,
#: which is precisely how 0x05's row rate read 126.06 against a 125.000 ADC.
BEAT_MARKER = 156
HDR_WORD_LEN = 4  # the four bytes BEFORE the declared count, read as one u32 LE
#: Pre-stated in RING-POLL-SPLIT §P1, before the header run, as the reading for `[0:4]`: POSITION if it
#: steps by exactly the previous reply's declared count on >= 95 % of consecutive pairs. It did not.
#: Worn, 2026-10-06, 180 s: `[0:4]` read 0 on all 887 replies, every one of the 886 steps was 0, and 11
#: pairs (1.2 %) matched — the replies that had declared 0. The read was sound, because `[4:6]` lives in
#: the same six bytes and varied reply to reply (250, 0, 40, 13, ...).
#: That run used a SCRATCH copy of this probe, which was never committed, so the next firmware would
#: have cost the same patch again. The header is recorded here instead.
HEADER_POSITION_SHARE = 0.95


def parse_counts(payload: bytes) -> tuple[int | None, int]:
    """`(declared_record_count, body_len)` for one 0x03 reply. Declared count is the u16 LE at [4:6].

    Returns `None` for the count when the payload is too short to carry the header — which is a
    DIFFERENT fact from a reply declaring zero records, and the caller must not merge them."""
    if len(payload) < HDR:
        return None, max(0, len(payload) - HDR)
    return struct.unpack_from("<H", payload, 4)[0], len(payload) - HDR


def parse_header_word(payload: bytes) -> int | None:
    """The u32 LE at `[0:4]` of one 0x03 reply, or `None` when the payload cannot carry the header.

    ∅ `None` is the ABSENCE of a read; 0 is a value the device sent. The two must not render alike
    here of all places, because the measured value IS 0: a reader that returned 0 for a reply it was
    too short to read would report the measured constant for a reply it never examined, and a later
    firmware that fills the field would be told apart from a truncated link by nothing at all.

    The field carries no documented meaning. `oxyii.ppg_stream_offset` is the sibling 0x04 field that
    would hold a position, and it reads dead on this ring too, so a consumer has no device position on
    either opcode — see `header_word_stats` for the reading and the constant above for its criterion."""
    if len(payload) < HDR:
        return None
    return int.from_bytes(payload[:HDR_WORD_LEN], "little")


def header_word_stats(samples: list[dict]) -> dict:
    """PURE: what `[0:4]` did over one run, judged against the share pre-stated above.

    A pair is examinable only when BOTH replies were read AND the earlier one declared a count — the
    step is compared against that count, so a truncated reply excludes its pair rather than scoring as
    a mismatch. Excluded pairs are published beside the examined ones, never folded into them.

    ∅ Every derived field is `None` over zero reads or zero pairs. `header_read` and `header_absent`
    are counts of examined things, so 0 is a real answer for those two alone.

    A reply declaring 0 records matches a step of 0, which is why P1's 11 of 886 is not evidence of a
    position: the artifact is kept rather than filtered, because the criterion was stated with it in."""
    read = [s for s in samples if s.get("hdr0") is not None]
    vals = {s["hdr0"] for s in read}
    out: dict = {
        "header_read": len(read),
        "header_absent": len(samples) - len(read),
        "header_values_distinct": len(vals) if read else None,
        "header_min": min(vals) if read else None,
        "header_max": max(vals) if read else None,
        "header_constant": (len(vals) == 1) if read else None,
        "header_pairs": None,
        "header_pairs_excluded": 0,
        "header_steps_matching_count": None,
        "header_position_share": None,
        "header_nondecreasing": None,
        "header_reading": None,
    }
    pairs = []
    for a, b in zip(samples, samples[1:]):
        if a.get("hdr0") is None or b.get("hdr0") is None or a.get("count") is None:
            out["header_pairs_excluded"] += 1
            continue
        pairs.append((a, b))
    if not pairs:
        return out
    match = sum(1 for a, b in pairs if b["hdr0"] - a["hdr0"] == a["count"])
    share = match / len(pairs)
    out["header_pairs"] = len(pairs)
    out["header_steps_matching_count"] = match
    out["header_position_share"] = round(share, 4)
    out["header_nondecreasing"] = all(b["hdr0"] >= a["hdr0"] for a, b in pairs)
    out["header_reading"] = "position" if share >= HEADER_POSITION_SHARE else "not-a-position"
    return out


def marker_stats(body: bytes, marker: int = BEAT_MARKER) -> tuple[int, int]:
    """`(marker_count, isolated_count)` in one reply body. ISOLATED means neither neighbour is also the
    marker value — the property §2/§7.3 rely on to tell an inserted row from a sample that merely
    happens to equal 156. A run of markers is NOT a beat, and merging the two counts would reproduce
    the error those sections exist to document. Reply boundaries are edges: a marker at position 0 or
    -1 is judged on the neighbour it has, because the alternative is dropping real markers."""
    n = iso = 0
    for i, v in enumerate(body):
        if v != marker:
            continue
        n += 1
        prev_ok = i == 0 or body[i - 1] != marker
        next_ok = i == len(body) - 1 or body[i + 1] != marker
        if prev_ok and next_ok:
            iso += 1
    return n, iso


# A reply that never arrived took its records with it: the ring empties its buffer for each poll. The
# interval across it is about two poll periods, so an interval above this many periods holds a loss.
GAP_PERIODS = 1.5
# Header and CRC of one frame: the bytes `oxyii.decode` takes off around the payload.
FRAME_OVERHEAD = 8


def losses_before(samples: list[dict]) -> tuple[list[int], float | None]:
    """(losses seen up to each reply, median interval between replies in s).

    A truncated reply counts as a loss, because its records did not reach us either. A reply that
    declares zero records does not: it is an answer. The median is of this run's own intervals, so it
    holds the write time of the poll loop, which `1 / hz` does not."""
    steps = [b["t"] - a["t"] for a, b in zip(samples, samples[1:])]
    if not steps:
        return [0] * len(samples), None
    period = statistics.median(steps)
    seen, n = [0], 0
    for step, s in zip(steps, samples[1:]):
        n += s["count"] is None or step > GAP_PERIODS * period
        seen.append(n)
    return seen, period


def summarise(samples: list[dict], cap: int = REC_CAP) -> dict:
    """PURE: turn the per-reply log into the two rates §7.4 asks for, plus the saturation evidence.

    The header word `[0:4]` rides along as a DIAGNOSTIC — `header_word_stats` judges it against its own
    pre-stated share, and that reading is not what this gate's status decides. One tool emits one
    verdict object, and the status answers §7.4's rate question only; a second question wearing the
    same status word would claim this run had been designed to decide it.

    `rate_all` uses every reply with records; `rate_unsat` excludes any reply that pinned at the cap
    AND the interval that follows it, because a saturated reply tells you the buffer was full at some
    unknown earlier moment — its records did not all arrive in that interval. Both are reported: if
    they disagree, the saturated ones are the reason, and that disagreement is the finding."""
    # ∅ ABSENCE-SURVEY 0d996418bc7c: `parse_counts` returns count None for a reply too short to carry the
    # header — a DIFFERENT fact from a reply declaring zero, which `(count or 0)` merged. Truncated replies
    # are counted on their own and never enter the record sums.
    truncated = [s for s in samples if s["count"] is None]
    seen, period = losses_before(samples)
    kept = [(s, n) for s, n in zip(samples, seen) if s["count"] is not None and s["count"] > 0]
    with_recs = [s for s, _ in kept]
    sat = [s for s in with_recs if s["count"] >= cap]
    out = {
        "replies": len(samples),
        "replies_truncated": len(truncated),
        "replies_with_records": len(with_recs),
        "saturated_replies": len(sat),
        "saturated_fraction": round(len(sat) / len(with_recs), 4) if with_recs else None,
        "cap": cap,
        "total_records": sum(s["count"] for s in with_recs),
        "rate_all_hz": None,
        "rate_unsaturated_hz": None,
        "span_s": None,
    }
    out.update(header_word_stats(samples))
    span = 0.0
    if len(with_recs) >= 2:
        span = with_recs[-1]["t"] - with_recs[0]["t"]
        out["span_s"] = round(span, 3)
        # The first reply's records were buffered BEFORE the window opened, so they are not part of
        # what arrived during it — counting them inflates the rate on short runs.
        if span > 0:
            out["rate_all_hz"] = round(sum(s["count"] for s in with_recs[1:]) / span, 3)
    # Unsaturated: keep consecutive pairs where NEITHER end saturated, and sum records over those
    # intervals only. This is stricter than dropping saturated replies, because the interval AFTER a
    # saturated reply is also untrustworthy.
    #
    # A pair across a lost reply goes out too: its interval stays and its records are gone, and 10 % of
    # lost replies moved a 125 Hz source onto the 112.9 Hz candidate. The pairs AFTER it go out as well.
    # Replies that are only LATE give one long interval and then short ones: a gap of k periods can release
    # k replies together, which makes k - 1 short pairs. To keep those would move the rate up. k rounds UP,
    # because a gap of 5.3 periods still releases a sixth reply early.
    num = den = 0.0
    left_out, owed = 0, 0  # owed: pairs that a gap before them still takes out
    for (a, na), (b, nb) in zip(kept, kept[1:]):
        lossy = nb > na
        if lossy:
            late = math.ceil((b["t"] - a["t"]) / period) - 1 if period else len(kept)
            owed = max(owed, late, 1)
        elif owed:
            lossy, owed = True, owed - 1
        if a["count"] >= cap or b["count"] >= cap:
            continue
        if lossy:
            left_out += 1
            continue
        num += b["count"]
        den += b["t"] - a["t"]
    if den > 0:
        out["rate_unsaturated_hz"] = round(num / den, 3)
        out["unsaturated_span_s"] = round(den, 3)
    out["reply_period_s"] = None if period is None else round(period, 4)
    out["replies_missed"] = seen[-1] if seen else 0
    out["pairs_left_out_for_loss"] = left_out
    # MARKER-CORRECTED rate: rows minus inserted markers, the comparison §2 used to recover the
    # 125.000 ADC from 0x05's 126.06 row rate. Reported SEPARATELY from the row rate, never instead
    # of it — which of the two is "the sample rate" is the question, so collapsing them answers it by
    # assumption.
    out["markers_total"] = sum(s.get("markers") or 0 for s in with_recs)
    out["markers_isolated"] = sum(s.get("isolated") or 0 for s in with_recs)
    # Gated on the ROW RATE rather than on the span, because they have exactly the same precondition
    # (a positive span over >=2 record-bearing replies) and testing the span twice invites the two to
    # drift apart — the second test then guards a case the first has already made impossible.
    if out["rate_all_hz"] is not None:
        mk = sum(s.get("markers") or 0 for s in with_recs[1:])
        out["marker_rate_hz"] = round(mk / span, 3)
        out["rate_minus_markers_hz"] = round(out["rate_all_hz"] - mk / span, 3)
    return out


# ── tepna.verdict/1 — the VERDICT lines as ONE object (VERDICT-CONTRACT wave 2) ──────────────────
# The question is §7.4's: 112.9 Hz or 125.000 Hz — a two-hypothesis MEASUREMENT, not a health gate:
# PASS means DECIDED (the rate sits inside exactly one candidate's band), never "good".
# The band is the one `verdict()` has always applied
# (within 2 % of a candidate), pre-stated here as the criterion; the candidates are 10 % apart so at
# most one can match. PASS ⇔ the unsaturated rate sits within 2 % of exactly one candidate (which one
# is the RESULT, not the criterion) · FAIL neither (a third answer) · UNDERPOWERED no unsaturated
# interval (0 usable pairs, minimum 1 — the run measured the polling) · UNKNOWN the ring returned no
# records (an empty reply and a wrong argument are indistinguishable here, so nothing was decided).
# Population: the replies — those carrying records were examined, empty ones excluded.
VERDICT_GATE = "oxyii-0x03-record-rate"
RATE_CANDIDATES_HZ = (112.9, 125.0)
RATE_BAND = 0.02
# One poll period of timing error at the ends of the span must stay inside the band: 0.2 s at 5 Hz is 2 %
# of 10 s. Below it one pair decided between the candidates.
MIN_UNSATURATED_SPAN_S = 10.0
# The poll period is the median interval between replies. When about half of the replies are lost, the
# median is two periods, no interval looks long and the loss is invisible. The polls sent still show it.
MIN_REPLY_SHARE = 0.6
VERDICT_CRITERION = {"name": "rate_within_candidate", "threshold": RATE_BAND, "unit": "fraction", "direction": "lte"}


def _no_rate_reason(s: dict) -> str:
    """Why no usable pair is left. The two causes need opposite actions, so each has its own count."""
    lost = s.get("pairs_left_out_for_loss")
    return (
        f"0 unsaturated reply pairs, minimum 1: {s['saturated_replies']} of {s['replies_with_records']} "
        f"replies pinned at the {s['cap']}-record cap"
        + (f", and {lost} pairs lay beside a lost reply" if lost else "")
        + " — this run measured the polling, not the device"
    )


def _few_replies(s: dict) -> str | None:
    """The refusal text when too many polls got no reply, else None. Only a live run counts its polls."""
    polls = s.get("polls_sent")
    if polls is None or s["replies"] >= MIN_REPLY_SHARE * polls:
        return None
    return (
        f"{s['replies']} replies to {polls} polls, minimum {MIN_REPLY_SHARE:.0%}: below that the loss hides "
        "in the poll period and the rate is not measured"
    )


def _short_span(s: dict) -> str | None:
    """The refusal text when the unsaturated span cannot separate the candidates, else None."""
    span = s.get("unsaturated_span_s")
    if span is None or span >= MIN_UNSATURATED_SPAN_S:
        return None
    return (
        f"{span} s of unsaturated replies, minimum {MIN_UNSATURATED_SPAN_S:g} s: one poll period of timing "
        "error is wider than the band below that"
    )


def verdict_object(s: dict) -> dict:
    """PURE over `summarise()`'s dict."""
    r = s.get("rate_unsaturated_hz")
    pop = {
        "checked": s["replies_with_records"],
        "eligible": s["replies"],
        "excluded": s["replies"] - s["replies_with_records"],
    }
    ev = ["capture-host/probe_oxyii_0x03.py"]
    tool = "capture-host/probe_oxyii_0x03.py"
    keep = (
        "replies",
        "replies_truncated",
        "replies_with_records",
        # None when the summary did not come from a live run, which alone can count these two.
        "polls_sent",
        "bytes_undecoded",
        "replies_missed",
        "pairs_left_out_for_loss",
        "reply_period_s",
        "saturated_replies",
        "saturated_fraction",
        "cap",
        "total_records",
        "rate_all_hz",
        "rate_unsaturated_hz",
        "span_s",
        "unsaturated_span_s",
        # The header diagnostic travels in the object, because a reader of the object must not have to
        # open the log to learn whether `[0:4]` moved. The status above it stays the rate's.
        "header_read",
        "header_absent",
        "header_values_distinct",
        "header_constant",
        "header_pairs",
        "header_pairs_excluded",
        "header_steps_matching_count",
        "header_position_share",
        "header_nondecreasing",
        "header_reading",
    )
    result = {k: s.get(k) for k in keep}
    if s["replies_with_records"] == 0:
        return VD.make(
            gate=VERDICT_GATE,
            status="UNKNOWN",
            population=pop,
            criterion=VERDICT_CRITERION,
            result=result,
            evidence=ev,
            tool=tool,
            reason=(
                f"{s['replies_truncated']} of {s['replies']} replies were too short to carry the 0x03 header — "
                "malformed replies, not an empty ring, so nothing was decided"
            )
            if s.get("replies_truncated")
            else "the ring returned no 0x03 records — an empty reply and a wrong request "
            "argument are indistinguishable, so nothing was decided",
        )
    if s["replies_with_records"] < 2:  # one reply makes no pair, so no rate can exist
        return VD.make(
            gate=VERDICT_GATE,
            status="UNDERPOWERED",
            population=pop,
            criterion=VERDICT_CRITERION,
            result=result,
            evidence=ev,
            tool=tool,
            reason=f"{s['replies_with_records']} reply with records, minimum 2: one reply makes no "
            "interval, so this run measured no rate — run the probe longer",
        )
    refusal = _no_rate_reason(s) if r is None else _few_replies(s) or _short_span(s)
    if r is None or refusal:
        return VD.make(
            gate=VERDICT_GATE,
            status="UNDERPOWERED",
            population=pop,
            criterion=VERDICT_CRITERION,
            result=result,
            evidence=ev,
            tool=tool,
            reason=refusal,
        )
    matched = [hz for hz in RATE_CANDIDATES_HZ if abs(r - hz) / hz <= RATE_BAND]
    result["matched_hz"] = matched
    result["closest_fraction"] = round(min(abs(r - hz) / hz for hz in RATE_CANDIDATES_HZ), 4)
    ok = len(matched) == 1
    return VD.make(
        gate=VERDICT_GATE,
        status="PASS" if ok else "FAIL",
        population=pop,
        criterion=VERDICT_CRITERION,
        result=result,
        evidence=ev,
        tool=tool,
        reason=None
        if ok
        else f"{r} Hz is within {RATE_BAND:.0%} of neither "
        f"{RATE_CANDIDATES_HZ[0]} nor {RATE_CANDIDATES_HZ[1]} Hz — a third answer",
    )


def verdict_sample() -> dict:
    """The object the adoption gate reads (`--verdict-sample`): synthetic replies at 125 Hz, no ring."""
    rows = [{"t": i * 0.2, "count": 25, "markers": 0, "isolated": 0} for i in range(51)]
    return verdict_object(summarise(rows))


def verdict(s: dict) -> list[str]:
    """State what the numbers support, INCLUDING when they support nothing. §7.4 is a choice between
    112.9 and 125.000, so the honest outcomes are 'one of them', 'neither', and 'cannot tell'."""
    r = s.get("rate_unsaturated_hz")
    if s["replies_with_records"] == 0:
        return [
            "VERDICT: the ring returned NO 0x03 records — worn? correct argument? See --arg.",
            "  An empty reply and a wrong request argument are indistinguishable here.",
        ]
    if s["replies_with_records"] < 2:  # one reply makes no pair, so no rate can exist
        return [
            "VERDICT: only one reply carried records — one reply makes no interval, so no rate.",
            "  Run the probe longer (--seconds) and re-run; polling faster does not help here.",
        ]
    if r is None:
        return [
            "VERDICT: no unsaturated interval — every usable pair had a reply at the cap"
            + (" or lay beside a lost reply." if s.get("pairs_left_out_for_loss") else "."),
            f"  {s['saturated_replies']}/{s['replies_with_records']} replies pinned at {s['cap']}."
            "  Poll faster (--hz) and re-run; this run measures the POLLING, not the device.",
        ]
    few = _few_replies(s)
    if few:
        return [f"VERDICT: too many polls got no reply — {few}.", "  Move the ring closer and re-run."]
    short = _short_span(s)
    if short:
        return [f"VERDICT: too short to decide — {short}.", "  Run the probe longer (--seconds) and re-run."]
    lines = [f"VERDICT: unsaturated rate {r} Hz over {s.get('unsaturated_span_s')} s"]
    if s["saturated_fraction"]:
        lines.append(
            f"  ⚠ {s['saturated_replies']}/{s['replies_with_records']} replies "
            f"({s['saturated_fraction']:.1%}) hit the {s['cap']}-record cap — see the warning "
            "in this file's header; a high fraction makes even the unsaturated rate suspect."
        )
    for name, hz in (("112.9", 112.9), ("125.000", 125.0)):
        if abs(r - hz) / hz <= 0.02:
            lines.append(f"  → consistent with {name} Hz (within 2 %)")
    if all(abs(r - hz) / hz > 0.02 for hz in (112.9, 125.0)):
        lines.append("  → consistent with NEITHER candidate — a third answer, not a tie-break")
    if s.get("header_reading") is None:
        lines.append(
            f"  [0:4]: no examinable pair ({s['header_read']} read, {s['header_absent']} absent) — "
            "the header word has no reading from this run"
        )
    else:
        lines.append(
            f"  [0:4] reads {s['header_reading']}: {s['header_steps_matching_count']}/{s['header_pairs']} "
            f"steps match the previous declared count ({s['header_position_share']:.1%}), against the "
            f"{HEADER_POSITION_SHARE:.0%} pre-stated in §P1; values "
            f"{s['header_min']}..{s['header_max']}"
        )
    return lines


async def run(address: str, seconds: float, hz: float, arg_hex: str | None) -> dict:
    arg = bytes.fromhex(arg_hex) if arg_hex else SAMPLES_A_ARG
    # ADDRESS-ONLY (standing ruling): a name filter would connect to a stranger's ring as readily.
    dev = await BleakScanner.find_device_by_filter(
        lambda d, adv: oxy_presence.is_expected_ring(d.address, address), timeout=25
    )
    if dev is None:
        raise SystemExit("ring not advertising — wear it (finger in), app closed, daemon stopped.")

    reasm = oxyii.Reassembler()
    samples: list[dict] = []
    beats: list[dict] = []
    got: asyncio.Queue = asyncio.Queue()
    # Every byte that arrived, less the bytes of each frame that decoded. It needs no second look at a
    # frame, so it stays true whichever layer refuses a bad one.
    undecoded = 0

    def on_notify(_h, data) -> None:
        nonlocal undecoded
        # feed() yields whole FRAMES; decode() is the validator that splits one into (op, payload)
        # and returns None on a bad header/CRC (capture.py:3995). Timestamp at arrival, not after
        # decode, so a slow decode cannot smear the interval the rate is computed from.
        t = time.monotonic()
        undecoded += len(data)
        for op, payload in filter(None, map(oxyii.decode, reasm.feed(data))):
            undecoded -= FRAME_OVERHEAD + len(payload)
            got.put_nowait((t, op, payload))

    async with BleakClient(dev, timeout=30) as cl:
        # Resolve the two characteristics the way capture.py does (capture.py:3908-3913) — by UUID
        # over the discovered services, not by a hardcoded handle.
        wch = nch = None
        for svc in getattr(cl, "services", []) or []:
            for ch in svc.characteristics:
                u = ch.uuid.lower()
                if u == oxyii.OXYII_WRITE.lower():
                    wch = ch
                if u == oxyii.OXYII_NOTIFY.lower():
                    nch = ch
        if wch is None or nch is None:
            raise SystemExit("ring GATT does not expose the OxyII write/notify pair")
        await cl.start_notify(nch, on_notify)
        await cl.write_gatt_char(wch, oxyii.auth_frame(), response=False)
        await asyncio.sleep(0.4)
        await cl.write_gatt_char(wch, oxyii.setup_frame(), response=False)
        await asyncio.sleep(0.4)
        period = 1.0 / hz
        end = time.monotonic() + seconds
        n = 0
        while time.monotonic() < end:
            await cl.write_gatt_char(wch, oxyii.encode(OP_SAMPLES_A, arg, n & 0xFF), response=False)
            n += 1
            # Poll 0x04 once a second alongside, for §2.1's marker-vs-beat ratio — same session, so
            # the two are directly comparable rather than being stitched from separate runs.
            if n % max(1, int(hz)) == 0:
                await cl.write_gatt_char(wch, oxyii.live_frame(), response=False)
            await asyncio.sleep(period)
            while not got.empty():
                t, op, payload = got.get_nowait()
                if op == OP_SAMPLES_A:
                    cnt, blen = parse_counts(payload)
                    body = payload[HDR : HDR + (cnt or 0)]
                    mk, iso = marker_stats(body)
                    samples.append(
                        {
                            "t": t,
                            "count": cnt,
                            "body_len": blen,
                            "payload_len": len(payload),
                            "markers": mk,
                            "isolated": iso,
                            # Kept so the LAYOUT itself stays checkable after the fact rather
                            # than only the numbers derived from it. `hdr_hex` is the whole 6-byte
                            # header, the declared count included, because the count is what proves
                            # the header was read when `hdr0` reads a constant.
                            "body_hex": body.hex(),
                            "hdr0": parse_header_word(payload),
                            "hdr_hex": payload[:HDR].hex(),
                        }
                    )
                elif op == oxyii.OP_LIVE:
                    live = oxyii.parse_live(payload)
                    if live:
                        beats.append({"t": t, "pr": live.get("pr"), "spo2": live.get("spo2")})
        await cl.stop_notify(nch)

    s = summarise(samples)
    s["polls_sent"] = n
    s["bytes_undecoded"] = undecoded
    s["beats_polled"] = len(beats)
    prs = [b["pr"] for b in beats if b.get("pr")]
    # ∅ ABSENCE-SURVEY fc45870e8f2f: the mean (and records_per_beat from it) rests on the polls that carried
    # a PR, not on beats_polled — publish that n, so 12 readings and 600 do not look alike.
    s["reported_pr_n"] = len(prs)
    s["reported_pr_mean"] = round(sum(prs) / len(prs), 1) if prs else None
    if s.get("rate_unsaturated_hz") and prs:
        # §2.1: markers per beat. Reported PR is beats/min; records are per second.
        s["records_per_beat"] = round(s["rate_unsaturated_hz"] * 60.0 / (sum(prs) / len(prs)), 3)
    return {"summary": s, "samples": samples, "beats": beats}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Measure the 0x03 LIVE_SAMPLES_A record rate (worn ring).")
    ap.add_argument("--address", help="the ring's BLE address, from the box's config.yaml")
    ap.add_argument("--seconds", type=float, default=600.0, help="≥600 recommended (§7.4)")
    ap.add_argument("--hz", type=float, default=5.0, help="poll rate; higher = less saturation risk")
    ap.add_argument("--arg", default=None, help="request-argument hex override, e.g. 0701")
    ap.add_argument("--json", default=None, help="write the full per-reply log here")
    ap.add_argument(
        "--verdict-sample",
        action="store_true",
        help="print one tepna.verdict/1 object over synthetic replies and exit (the adoption gate reads this)",
    )
    a = ap.parse_args(argv)
    if a.verdict_sample:
        print(json.dumps(verdict_sample(), indent=1))
        return 0
    if not a.address:
        ap.error("--address is required: the ring's BLE address, from the box's config.yaml")
    if BleakScanner is None:
        raise SystemExit("probe_oxyii_0x03: bleak is not installed — this probe needs a radio stack")
    res = asyncio.run(run(a.address, a.seconds, a.hz, a.arg))
    for line in verdict(res["summary"]):
        print(line)
    print()
    for k, v in res["summary"].items():
        print(f"  {k:24} {v}")
    # One line, the object, after the prose; the same object rides the JSON log at the top level.
    res["verdict"] = verdict_object(res["summary"])
    print(json.dumps(res["verdict"]))
    if a.json:
        with open(a.json, "w", encoding="utf-8") as fh:
            json.dump(res, fh, indent=1)
        print(f"\nper-reply log → {a.json}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
