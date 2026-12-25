# tepna-capture — cpap_rc03.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# CPAP-AS11-BLE-WIRE-NOW WU8: decode the AS11's archived waveforms (the `rc03` spool family), and
# measure them against the SD card. Read-only, like `cpap_spool_decode.py`: the box stores the bytes.
#
# Format FACTS are cited from m-kozlowski/airbreak-plus docs/as11/rpc_spools.md. The implementation is
# Tepna's own. Two facts here come from our own measurement and differ from that document:
#
#   · A block holds (end − start) / interval + 1 samples, because `end` is the time of the LAST sample.
#     Over 7,137 blocks this count leaves at most 7 spare bits; one sample fewer leaves whole codes.
#   · The time stamps of one night are a sample COUNT, not a clock. At some block boundaries a 6.25 Hz
#     channel loses 0.1 to 0.4 s of signal, and the next stamp does not show it. Each channel loses its
#     own amount: flow and mask pressure of one night end up to 3.6 s apart. The 0.5 Hz channels move
#     the other way against the card, by one to three samples. `score_night` measures that slip; nothing
#     here corrects a stamp.
#
# `score_night` MEASURES and decides nothing. The bands stand in the brief, §8.4.
from __future__ import annotations

import argparse
import collections
import itertools
import json
import math
import sys
from datetime import datetime, timedelta

import cpap_edf
import cpap_spool_decode as spool

# outer field number -> (spool type, card file suffix, card label, card samples per archived sample)
SIGNALS = {
    18: ("RespiratoryFlow6p25Hz", "BRP", "Flow", 4),
    19: ("MaskPressure6p25Hz", "BRP", "Press", 4),
    20: ("Leak0p5Hz", "PLD", "Leak", 1),
    21: ("InspiratoryPressure0p5Hz", "PLD", "Press", 1),
}
_MAGIC = b"RC03"
EPOCH = datetime(1970, 1, 1)  # no zone: every civil time here is plain arithmetic on this date
# How far the shift is searched, in ms: both ways for the first block, then behind and ahead of the last one.
_REACH_MS, _NEAR_MS, _FAR_MS = 6000, 500, 2000


class BadBlock(ValueError):
    """A block that does not read as RC03. Raised, never decoded as a short or a padded signal."""


def decode_block(block: bytes, count: int) -> tuple[list[int], list[int]]:
    """`(parameters, raw samples)` of one RC03 block that must hold exactly `count` samples.

    One length byte, the magic, six zigzag varints, two signed 16-bit seeds, then one Rice code per
    second difference. The block does not state its own count, so the spare bits are the check: more
    than one byte of them means `count` is wrong."""
    if block[1:5] != _MAGIC:
        raise BadBlock("the block does not start with the RC03 magic")
    body = block[block[0] + 1 :]
    params: list[int] = []
    at = 5
    for _ in range(6):
        value, at = spool._varint(block, at)
        params.append(spool._zigzag(value))
    if at != block[0] + 1:
        raise BadBlock(f"the six parameters end at byte {at} and the header at byte {block[0] + 1}")
    modulus = params[4]
    if modulus < 1 or modulus & (modulus - 1):
        raise BadBlock(f"the Rice modulus {modulus} is not a power of two")
    if count < 2 or len(body) < 4:
        raise BadBlock(f"{count} samples in {len(body)} bytes leaves no room for the two seeds")
    low = modulus.bit_length() - 1
    out = [int.from_bytes(body[0:2], "little", signed=True), int.from_bytes(body[2:4], "little", signed=True)]
    bits = "".join(f"{b:08b}" for b in body[4:])
    pos = 0
    for n in range(2, count):
        stop = bits.find("0", pos)
        end = stop + 1 + low
        if stop < 0 or end > len(bits):
            raise BadBlock(f"the stream ends at sample {n} of {count}")
        code = (stop - pos) * modulus + int("0" + bits[stop + 1 : end], 2)
        out.append(2 * out[-1] - out[-2] + spool._zigzag(code))
        pos = end
    if len(bits) - pos > 7:
        raise BadBlock(f"{len(bits) - pos} bits are left after {count} samples")
    return params, out


def _message(buf: bytes, need: dict[int, int], where: str) -> dict:
    """`{field: value}` of one message level. Each field of `need` (field -> wire type) must be there."""
    got = {f: (wt, v) for f, wt, v, _n in spool.walk(buf)}
    for f, wt in need.items():
        if f not in got or got[f][0] != wt:
            raise BadBlock(f"{where} holds no field {f} of wire type {wt}")
    return {f: v for f, (_wt, v) in got.items()}


def decode_round(raw: bytes) -> list[dict]:
    """The blocks of one committed round, in stored order. A field that is not an archived signal is
    refused by name: a dropped block would read as a gap in the night. A damaged round raises `BadBlock`
    or `spool.TruncatedRound` and nothing else, because a caller names those two and reads on."""
    out = []
    for fn, wt, wrapper, _size in spool.walk(raw):
        if fn not in SIGNALS or wt != 2:
            raise BadBlock(f"outer field {fn} is not an archived signal")
        record = _message(_message(wrapper, {2: 2}, "the wrapper")[2], {1: 0, 2: 0, 3: 0, 4: 2}, "the record")
        step, start, end = record[1], record[2], record[3]
        if step == 0:
            raise BadBlock("the sample interval is 0 ms")
        params, samples = decode_block(record[4], (end - start) // step + 1)
        try:
            scale = params[0] * 10.0 ** params[1]
        except OverflowError:
            raise BadBlock(f"the scale {params[0]}e{params[1]} is out of range") from None
        out.append(
            {
                "signal": SIGNALS[fn][0],
                "interval_ms": step,
                "start_ms": start,
                "end_ms": end,
                "scale": scale,
                "values": [s * scale for s in samples],
            }
        )
    return out


def read_blocks(root: str, signal: str, since: datetime | None = None) -> tuple[list[dict], list[str]]:
    """`(blocks in time order, problems)` for one signal over the whole spool store. Two rounds can
    serve one block; the first one read stays. A round that is absent or does not decode is named.
    `since` leaves out the rounds that the box committed before it."""
    blocks: dict[int, dict] = {}
    problems = []
    for row, path in spool.iter_committed(root):
        if row.get("spool_type") != signal:
            continue
        if since is not None and datetime.fromisoformat(row["ts"]) < since:
            continue
        if path is None:
            problems.append(f"{row.get('file')}: the round file is absent")
            continue
        with open(path, "rb") as fh:
            raw = fh.read()
        try:
            for b in decode_round(raw):
                blocks.setdefault(b["start_ms"], b)
        except (BadBlock, spool.TruncatedRound) as e:
            problems.append(f"{row['file']}: {e}")
    return [blocks[t] for t in sorted(blocks)], problems


def card_signal(raw: bytes, label: str, tz_min: int) -> tuple[int, int, list[float]]:
    """`(start ms, sample interval ms, values)` of the first card signal whose label starts with
    `label`. The card states local civil time and no zone, so the caller gives the offset."""
    edf = cpap_edf.read_edf(raw)
    sig = next(s for s in edf.signals if s.label.strip().startswith(label))
    civil = datetime.strptime(edf.startdate + edf.starttime, "%d.%m.%y%H.%M.%S")
    step = round(float(edf.record_duration) * 1000 / int(sig.spr))
    return (civil - EPOCH) // timedelta(milliseconds=1) - tz_min * 60000, step, spool._physical(sig)


def correlation(a: list[float], b: list[float]) -> float | None:
    """Pearson r, or None when one side does not vary: a flat block fixes no lag."""
    ma, mb = math.fsum(a) / len(a), math.fsum(b) / len(b)
    da, db = [x - ma for x in a], [x - mb for x in b]
    power = math.sumprod(da, da) * math.sumprod(db, db)
    return math.sumprod(da, db) / math.sqrt(power) if power > 0 else None


def reduce_card(card: list[float], first: int, count: int, ratio: int) -> list[float] | None:
    """`count` means of `ratio` card samples from index `first`, or None past either end of the card."""
    if first < 0 or first + count * ratio > len(card):
        return None
    return [math.fsum(card[i : i + ratio]) / ratio for i in range(first, first + count * ratio, ratio)]


def align(card: list[float], values: list[float], first: int, ratio: int, shifts) -> tuple[float, int] | None:
    """`(r, shift)` for the card shift that fits one block best, or None when no shift can be scored."""
    best = None
    for shift in shifts:
        part = reduce_card(card, first + shift, len(values), ratio)
        r = None if part is None else correlation(part, values)
        if r is not None and (best is None or r > best[0]):
            best = (r, shift)
    return best


def score_night(blocks: list[dict], start_ms: int, step_ms: int, card: list[float], ratio: int) -> dict:
    """Follow the card's shift block by block and score the samples at that shift.

    The search for the first block is ±6 s. Each later block looks from −0.5 s to +2 s around the block
    before it. A positive shift means the card shows the same signal LATER than the archive stamp."""
    reach = _REACH_MS // step_ms
    near, far = max(1, _NEAR_MS // step_ms), max(2, _FAR_MS // step_ms)
    window = range(-reach, reach + 1)
    ours: list[float] = []
    theirs: list[float] = []
    shifts: list[int] = []
    unscored = 0
    for b in blocks:
        first = round((b["start_ms"] - start_ms) / step_ms)
        best = align(card, b["values"], first, ratio, window)
        if best is None:
            unscored += 1
            continue
        shift = best[1]
        shifts.append(shift)
        window = range(shift - near, shift + far + 1)
        ours += b["values"]
        theirs += reduce_card(card, first + shift, len(b["values"]), ratio) or []
    if not shifts:
        return {"blocks": 0, "unscored": unscored, "samples": 0, "r": None, "rms": None, "shift_s": None, "slips": None}
    return {
        "blocks": len(shifts),
        "unscored": unscored,
        "samples": len(ours),
        "r": correlation(ours, theirs),
        "rms": math.dist(ours, theirs) / math.sqrt(len(ours)),
        "shift_s": [shifts[0] * step_ms / 1000, shifts[-1] * step_ms / 1000],
        "slips": sum(a != b for a, b in itertools.pairwise(shifts)),
    }


def wrong_rate(blocks: list[dict], step_ms: int, ratio: int) -> list[str]:
    """One line for each block interval that is not `ratio` card samples long.

    `score_night` compares sample `i` of a block with the card samples `i * ratio` and on. A card at another
    rate then gives a low `r` with no reason, and that reads as two recordings that disagree."""
    counts = collections.Counter(b["interval_ms"] for b in blocks if b["interval_ms"] != step_ms * ratio)
    return [
        f"{n} block(s) of {ms} ms a sample were not compared: the card has {step_ms} ms a sample, "
        f"and {ratio} of them make {step_ms * ratio} ms"
        for ms, n in sorted(counts.items())
    ]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Compare the AS11's archived waveforms with one SD-card file.")
    ap.add_argument("root", help="the spool store root (holds cpap_spool_ledger.jsonl and committed/)")
    ap.add_argument("edf", help="one BRP or PLD file from the card")
    ap.add_argument("--tz-min", type=int, required=True, help="the device's offset in minutes east of UTC")
    a = ap.parse_args(argv)
    chosen = [s for s in SIGNALS.values() if a.edf.endswith(f"_{s[1]}.edf")]
    if not chosen:
        names = " or ".join(sorted({f"_{suffix}.edf" for _s, suffix, _l, _r in SIGNALS.values()}))
        print(f"{a.edf}: the name does not end in {names}, so nothing was compared", file=sys.stderr)
        return 2
    with open(a.edf, "rb") as fh:
        raw = fh.read()
    code = 0
    for signal, _suffix, label, ratio in chosen:
        blocks, problems = read_blocks(a.root, signal)
        start, step, card = card_signal(raw, label, a.tz_min)
        stop = start + len(card) * step
        inside = [b for b in blocks if b["start_ms"] >= start and b["end_ms"] < stop]
        problems += wrong_rate(inside, step, ratio)
        inside = [b for b in inside if b["interval_ms"] == step * ratio]
        print(json.dumps({"signal": signal, **score_night(inside, start, step, card, ratio), "problems": problems}))
        if problems or not inside:
            code = 1
    return code


if __name__ == "__main__":
    sys.exit(main())
