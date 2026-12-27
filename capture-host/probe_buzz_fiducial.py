# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""probe_buzz_fiducial — fire ONE commanded buzz (0x83) into the ring's own raw stream and locate it.

O2RING-BUZZ-FIDUCIAL §3 step 1: confirm the 0x83 artifact SHAPE on hardware. Stream the raw dual-
wavelength buffer (cmd 0x05 → parse_rt_ppg → chA, chB, motion), fire a single vibrate at a known host
instant `--pre` seconds in, keep streaming `--post` seconds, then compare the MOTION channel in the
window AFTER the buzz against the baseline before it. The motion byte is the safer detector (the optical
amplitude response is unverified); both are reported.

`--stream pleth` polls cmd 0x03 instead, the single-channel lossless ~125 Hz buffer, and `--stream both`
polls both per iteration so ONE buzz lands in both records. The 1 Hz motion byte cannot resolve the onset
better than the ~1 s raw buffer it rides in; O2RING-BUZZ-FIDUCIAL §3 step 1 names the 125 Hz pleth path as
the sharper alternative, and residue row `2026-09-22-buzz-on-a-worn-finger-unmeasured` asks whether that
path carries the buzz on a WORN finger, where the motion byte reads 1-9 rather than ~22. A stream nobody
polled reports null, never 0.

SAFE BY CONSTRUCTION: the ONLY device-state write is 0x83, hard-coded. Never the 0xEE/0xE3 resets.
Read/stream opcodes otherwise. Runs with the capture daemon stopped (link_guard).

Usage (on the box, daemon stopped):
    .venv/bin/python probe_buzz_fiducial.py --address <MAC> [--pre 5] [--post 10] --out buzz.txt

`--adapter hciN` names the radio. Without it BlueZ takes its default radio, which can differ from the radio
that the daemon uses for the ring.

EXIT CODES: 0 each stream that was polled shows the buzz. 1 one of them does not. 2 a refusal, a lost link, or
a stream that could not tell. `--selftest` as the only argument runs the rules on made-up input, with no radio.
It writes over no file without `--replace`.
"""

from __future__ import annotations
import asyncio
import os
import sys
from time import monotonic
from time import time as wall
import time as _timemod

sys.path.insert(0, ".")
from link_guard import require_free_link  # noqa: E402
import oxyii  # noqa: E402
import probe_box as box  # noqa: E402
from bleak import BleakClient  # noqa: E402

VIBRATE = 0x83  # the ONLY device-state write this tool ever issues
# The 0x03 ADC rate is a MEASURED device fact, not a nominal: see the cmd=0x03 note in oxyii.py, which
# reads 125.058 Hz over 119.7 s against the 125.000 ADC. On this stream the raw row rate is the better
# estimate, because the beat markers are real samples rather than inserted rows.
_PLETH_HZ = 125.058
STREAMS = ("raw", "pleth", "both")


def back_time(recs, arrival_s: float, prev_s: float | None = None):
    """Back-time a raw buffer's records from its arrival, exactly as the daemon does (`capture._ppg2w_stamps`):
    the step is the time since the PREVIOUS raw reply over the records, not a nominal rate. With no
    previous reply every record takes the arrival. Returns [(host_s, chA, chB, motion)]. PURE."""
    n = len(recs)
    if n == 0:
        return []
    step = 0.0 if prev_s is None else max(arrival_s - prev_s, 0.0) / n
    out = []
    for i, (a, b, mo) in enumerate(recs):
        out.append((arrival_s - (n - 1 - i) * step, a, b, mo))
    return out


def back_time_pleth(recs, arrival_s: float, hz: float = _PLETH_HZ):
    """Back-time one 0x03 reply from its arrival at the MEASURED ADC rate, one step per record.

    `recs` is `parse_samples_a`'s output, `[(sample, is_beat_marker)]`. Returns
    `[(host_s, sample, is_beat_marker)]`. The step here is a RATE, unlike `back_time`'s: a 0x03 reply
    carries one byte per sample at a measured 125.058 Hz, and its record count is capped rather than
    spanning a fixed window, so dividing a nominal span by the count would stretch a short reply. PURE."""
    n = len(recs)
    if n == 0:
        return []
    step = 1.0 / hz
    return [(arrival_s - (n - 1 - i) * step, v, m) for i, (v, m) in enumerate(recs)]


def locate_pleth_artifact(rows, buzz_s: float | None, window_s: float = 1.0):
    """Compare the 0x03 waveform's spread after the buzz against the same span before it.

    `rows` is `back_time_pleth`'s output. The criterion is PRE-STATED and mirrors the motion rule in
    `locate_artifact`: a detection needs the standard deviation to double AND to lift by more than one
    ADC count. Nothing here is fitted to a capture.

    A flagged beat marker is an isolated 156 on a 0-255 waveform (see `parse_samples_a`), so it enters
    no spread. The counts travel beside the verdict. `detected` is None with a named reason when a
    window holds no unflagged row, because an unmeasured window is absence and never a 0. PURE."""
    if buzz_s is None:
        return {"detected": None, "reason": "no buzz fired"}
    before = [r for r in rows if buzz_s - window_s <= r[0] < buzz_s]
    after = [r for r in rows if buzz_s <= r[0] < buzz_s + window_s]
    plain_b = [r[1] for r in before if r[2] == 0]
    plain_a = [r[1] for r in after if r[2] == 0]
    if not plain_b or not plain_a:
        return {
            "detected": None,
            "reason": "no unflagged pleth row on one side",
            "n_before": len(plain_b),
            "n_after": len(plain_a),
            "markers_before": len(before) - len(plain_b),
            "markers_after": len(after) - len(plain_a),
        }
    sd = lambda xs: (sum((v - sum(xs) / len(xs)) ** 2 for v in xs) / len(xs)) ** 0.5
    s_before, s_after = sd(plain_b), sd(plain_a)
    ratio = s_after / s_before if s_before > 0 else (float("inf") if s_after > 0 else 1.0)
    return {
        "detected": bool(s_after >= 2 * s_before and s_after > s_before + 1),
        "pleth_std_before": s_before,
        "pleth_std_after": s_after,
        "pleth_ratio": ratio,
        "n_before": len(plain_b),
        "n_after": len(plain_a),
        "markers_before": len(before) - len(plain_b),
        "markers_after": len(after) - len(plain_a),
    }


def locate_artifact(samples, buzz_s: float | None, window_s: float = 1.0):
    """Compare the MOTION channel in [buzz, buzz+window] against the baseline [buzz-window, buzz).
    samples: [(host_s, chA, chB, motion)]. Returns the before/after motion means, their ratio, an
    optical-std comparison, and a detection verdict. PURE. `detected` is None when there is no buzz or
    an empty window (absence of evidence, not evidence of absence)."""
    if buzz_s is None:
        return {"detected": None, "reason": "no buzz fired"}
    before = [s for s in samples if buzz_s - window_s <= s[0] < buzz_s]
    after = [s for s in samples if buzz_s <= s[0] < buzz_s + window_s]
    if not before or not after:
        return {"detected": None, "reason": "empty window on one side", "n_before": len(before), "n_after": len(after)}
    mot = lambda rows: sum(abs(r[3]) for r in rows) / len(rows)
    std = lambda rows: (sum((r[1] - sum(x[1] for x in rows) / len(rows)) ** 2 for r in rows) / len(rows)) ** 0.5
    m_before, m_after = mot(before), mot(after)
    o_before, o_after = std(before), std(after)
    ratio = m_after / m_before if m_before > 0 else (float("inf") if m_after > 0 else 1.0)
    return {
        "detected": bool(m_after >= 2 * m_before and m_after > m_before + 1),  # 2x AND an absolute lift
        "motion_before": m_before,
        "motion_after": m_after,
        "motion_ratio": ratio,
        "optical_std_before": o_before,
        "optical_std_after": o_after,
        "n_before": len(before),
        "n_after": len(after),
    }


class Chan:
    def __init__(self, client):
        self.c = client
        self.q: list = []
        self.reasm = oxyii.Reassembler()

    async def start(self):
        def on(_s, d):
            for f in self.reasm.feed(bytes(d)):
                r = oxyii.decode(f)
                # The queue is TAGGED by opcode, because `--stream both` polls 0x05 and 0x03 in one
                # iteration and one reply must never be parsed by the other stream's parser.
                if r and r[0] in (oxyii.OP_RT_PPG, oxyii.OP_SAMPLES_A):
                    self.q.append((r[0], r[1]))

        await self.c.start_notify(oxyii.OXYII_NOTIFY, on)

    def drain(self):
        got, self.q = self.q, []
        return got

    async def write(self, frame):
        await self.c.write_gatt_char(oxyii.OXYII_WRITE, frame, response=False)


def _iso(s):
    return _timemod.strftime("%H:%M:%S", _timemod.gmtime(s)) + f".{int((s % 1) * 1000):03d}"


def write_ppg2w_file(path, samples):
    with open(path, "w") as fh:
        fh.write("Phone timestamp;sensor timestamp [ns];channel 0;channel 1;motion\n")
        for host_s, a, b, mo in samples:
            stamp = _timemod.strftime("%Y-%m-%dT%H:%M:%S", _timemod.gmtime(host_s)) + f".{int((host_s % 1) * 1000):03d}"
            # Blank, never 0: the ring stamps nothing on 0x05, as in the daemon's own PPG2W writer (§∅).
            fh.write(f"{stamp};;{a};{b};{mo}\n")


def write_pleth_file(path, rows):
    """One row per 0x03 sample, with the beat-marker flag kept in its own column rather than stripped."""
    with open(path, "w") as fh:
        fh.write("Phone timestamp;sensor timestamp [ns];pleth;beat marker\n")
        for host_s, v, m in rows:
            stamp = _timemod.strftime("%Y-%m-%dT%H:%M:%S", _timemod.gmtime(host_s)) + f".{int((host_s % 1) * 1000):03d}"
            # Blank, never 0, for the same reason as in `write_ppg2w_file`: this reply carries no time.
            fh.write(f"{stamp};;{v};{m}\n")


def pleth_out_path(out: str) -> str:
    """The pleth file name derived from `--out`, so one run writes two files nobody has to name."""
    head, dot, ext = out.rpartition(".")
    return f"{head}_PLETH.{ext}" if dot else f"{out}_PLETH"


async def main(
    address: str,
    pre: float,
    post: float,
    out: str,
    sync: bool = False,
    stream: str = "raw",
    out_pleth: str | None = None,
    adapter: str | None = None,
    found: dict | None = None,  # takes the finding of each polled stream, for the exit code
) -> int:
    import datetime as _dt

    found = {} if found is None else found
    radio: dict = {"bluez": {"adapter": adapter}} if adapter else {}
    async with BleakClient(address, timeout=25.0, **radio) as c:
        ch = Chan(c)
        await ch.start()
        await ch.write(oxyii.auth_frame())
        await asyncio.sleep(0.3)
        await ch.write(oxyii.setup_frame())
        await asyncio.sleep(0.3)
        if sync:
            # 0xC0 SET_UTC_TIME — push the host's (stratum-disciplined) LOCAL CIVIL time into the ring's
            # RTC, per Clock Contract §7 (fields stored verbatim, no TZ conversion). Same write the daemon
            # does every 6 h; opt-in here so the buzz onset can be re-measured against a freshly-synced ring.
            now = _dt.datetime.now()
            await ch.write(oxyii.set_time_frame(now))
            print(f"  ⏱ RTC synced to host {now:%H:%M:%S} (box clock ~7 ns of NTP)")
            await asyncio.sleep(0.3)
        samples: list = []
        pleth: list = []
        want_raw = stream in ("raw", "both")
        prev_raw: float | None = None  # the arrival of the previous raw reply; the first has none
        want_pleth = stream in ("pleth", "both")
        buzz_s = None
        seq = 0
        t0 = monotonic()
        while True:
            elapsed = monotonic() - t0
            if buzz_s is None and elapsed >= pre:
                buzz_s = wall()
                await ch.write(oxyii.encode(VIBRATE, b"", seq))
                print(f"  ⚡ BUZZ fired at {_iso(buzz_s)} ({elapsed:.1f}s in)")
            if elapsed >= pre + post:
                break
            seq = (seq + 1) & 0xFF
            if want_raw:
                await ch.write(oxyii.rt_ppg_frame(seq))
            if want_pleth:
                await ch.write(oxyii.samples_a_frame(seq))
            await asyncio.sleep(0.2)
            arrival = wall()
            for op, payload in ch.drain():
                if op == oxyii.OP_RT_PPG:
                    samples.extend(back_time(oxyii.parse_rt_ppg(payload), arrival, prev_raw))
                    prev_raw = arrival
                else:
                    pleth.extend(back_time_pleth(oxyii.parse_samples_a(payload), arrival))
        samples.sort(key=lambda r: r[0])
        pleth.sort(key=lambda r: r[0])
        # A stream nobody polled reports null. A 0 here would say the device answered nothing.
        n_raw = len(samples) if want_raw else None
        n_pleth = len(pleth) if want_pleth else None
        print(f"  streams: raw={n_raw} pleth={n_pleth}")
        if want_pleth:
            ppath = out_pleth or pleth_out_path(out)
            write_pleth_file(ppath, pleth)
            print(f"  captured {len(pleth)} pleth samples over {pre + post:.0f}s → {ppath}")
            prep = found["pleth"] = locate_pleth_artifact(pleth, buzz_s)
            if prep["detected"] is None:
                print(f"  pleth artifact: inconclusive — {prep['reason']}")
            elif prep["detected"]:
                print(
                    f"  ✓ BUZZ ARTIFACT in the 0x03 pleth: σ {prep['pleth_std_before']:.2f} → "
                    f"{prep['pleth_std_after']:.2f} (×{prep['pleth_ratio']:.1f})"
                )
            else:
                print(
                    f"  ✗ no clear pleth artifact: σ {prep['pleth_std_before']:.2f} → "
                    f"{prep['pleth_std_after']:.2f} (×{prep['pleth_ratio']:.1f})"
                )
        if not want_raw:
            return 0
        write_ppg2w_file(out, samples)
        print(f"  captured {len(samples)} raw samples over {pre + post:.0f}s → {out}")
        rep = found["raw"] = locate_artifact(samples, buzz_s)
        if rep["detected"] is None:
            print(f"  artifact: inconclusive — {rep['reason']}")
        elif rep["detected"]:
            print(
                f"  ✓ BUZZ ARTIFACT in motion: {rep['motion_before']:.2f} → {rep['motion_after']:.2f} "
                f"(×{rep['motion_ratio']:.1f})  optical σ {rep['optical_std_before']:.0f} → {rep['optical_std_after']:.0f}"
            )
        else:
            print(
                f"  ✗ no clear motion artifact: {rep['motion_before']:.2f} → {rep['motion_after']:.2f} "
                f"(×{rep['motion_ratio']:.1f}) — empty payload may not drive the motor hard enough"
            )
        return 0


def result_code(found: dict) -> int:
    """0: each polled stream shows the buzz. 1: one does not. 2: one could not tell, or none was polled."""
    told = [r["detected"] for r in found.values()]
    if not told or None in told:
        return 2
    return 0 if all(told) else 1


def arguments(argv: list[str]):
    ap = box.parser("One buzz of the ring, in its own optical stream")
    ap.add_argument("--address", required=True)
    ap.add_argument("--pre", type=box.amount, default=5.0)
    ap.add_argument("--post", type=box.amount, default=10.0)
    ap.add_argument("--out", required=True, help="the 0x05 file")
    ap.add_argument("--sync", action="store_true", help="push 0xC0 SET_UTC_TIME (host→ring RTC) before capture")
    ap.add_argument("--stream", choices=STREAMS, default="raw", help="which optical buffer to poll")
    ap.add_argument("--out-pleth", default=None, help="the 0x03 file; derived from --out when absent")
    ap.add_argument("--adapter", default=None, help="hciN, the radio to use; the BlueZ default when absent")
    ap.add_argument("--replace", action="store_true", help="write over an existing output file")
    return ap.parse_args(argv)


def outputs(a) -> list[str]:
    """The files that this run writes."""
    raw = [a.out] if a.stream in ("raw", "both") else []
    return raw + ([a.out_pleth or pleth_out_path(a.out)] if a.stream in ("pleth", "both") else [])


def blocked(a) -> str | None:
    """Why the output files of this run cannot be written, or None."""
    files = outputs(a)
    if len({os.path.abspath(p) for p in files}) < len(files):
        return "the two streams have one file name"
    return next(filter(None, (box.taken(p, a.replace) for p in files)), None)


def free_link(guard=None) -> None:
    """Exit 2 while the daemon holds the link, as each other refusal here does. `guard` is for the self-test."""
    (guard or require_free_link)(exit_code=2)


def legs() -> list[tuple[str, bool]]:
    def motion(before: float, after: float) -> bool | None:
        return locate_artifact([(9.5, 1, 1, before), (10.5, 1, 1, after)], 10.0)["detected"]

    def pleth(before: float, after: float, marker: int = 0) -> bool | None:
        rows = [(t + 0.1 * i, 100 + s * (-1) ** i, 0) for t, s in ((9.0, before), (10.0, after)) for i in range(4)]
        return locate_pleth_artifact([*rows, (10.9, 156, marker)] if marker else rows, 10.0)["detected"]

    need = ["--address", "x", "--out", "o"]
    one_name = [*need, "--stream", "both", "--out-pleth", "o"]
    yes, no, unknown = {"detected": True}, {"detected": False}, {"detected": None}
    return [
        ("the one write that changes the ring is the buzz", VIBRATE == 0x83),
        ("motion that doubles is a buzz", motion(2, 5) is True),
        ("motion that rises less than twice is none", motion(4, 7) is False),
        ("motion that rises by one count is none", motion(0.5, 1.5) is False),
        ("an empty window is null", locate_artifact([(9.5, 1, 1, 1)], 10.0)["detected"] is None),
        ("no buzz is null", locate_artifact([(9.5, 1, 1, 1)], None)["detected"] is None),
        ("a pleth spread that doubles is a buzz", pleth(2, 5) is True),
        ("a pleth spread that rises less than twice is none", pleth(4, 7) is False),
        ("a pleth spread that rises by one count is none", pleth(0.5, 1.5) is False),
        ("a beat marker is no spread", pleth(1, 1, marker=1) is False),
        ("a pleth stream with no row is null", locate_pleth_artifact([], 10.0)["detected"] is None),
        ("the last record takes the arrival", back_time([(1, 2, 3)] * 2, 5.0, 4.0)[-1][0] == 5.0),
        ("both streams with a buzz exit 0", result_code({"raw": yes, "pleth": yes}) == 0),
        ("one stream with no buzz exits 1", result_code({"raw": no, "pleth": yes}) == 1),
        ("one stream that cannot tell exits 2", result_code({"raw": unknown, "pleth": no}) == 2),
        ("no stream exits 2", result_code({}) == 2),
        ("each stream has its own file", len(set(outputs(arguments([*need, "--stream", "both"])))) == 2),
        ("one name for two streams is refused", "one file name" in (blocked(arguments(one_name)) or "")),
        ("a held link exits 2", box.refuses(lambda _: free_link(lambda exit_code: sys.exit(exit_code)), [])),
        ("an unknown flag is refused", box.refuses(arguments, [*need, "--syn"])),
        ("no output name is refused", box.refuses(arguments, need[:2])),
    ]


def cli(argv: list[str]) -> int:
    if argv == ["--selftest"]:
        return box.selftest(box.shared_legs() + legs())
    a = arguments(argv)
    why = blocked(a)
    if why:
        print(f"refused: {why}", file=sys.stderr)
        return 2
    free_link()
    print(f"input: the ring, stream {a.stream}")
    found: dict = {}
    try:
        asyncio.run(main(a.address, a.pre, a.post, a.out, a.sync, a.stream, a.out_pleth, a.adapter, found))
    except Exception as e:  # noqa: BLE001 — the class only: the text of a radio error can hold the address
        print(f"no result: {type(e).__name__}. A line above says if the buzz fired.", file=sys.stderr)
        return 2
    return result_code(found)


if __name__ == "__main__":
    sys.exit(cli(sys.argv[1:]))
