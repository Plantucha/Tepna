# tepna-capture — probe_as11_shadow.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
"""probe_as11_shadow — run the AS11 session detector in SHADOW mode against a natural session.
#
Increment 1 of the session-detector rollout (brief AS11-SESSION-DETECTOR-IMPLEMENTATION): the
operator tool that drives `cpap_supervisor` + `cpap_detect.ShadowDetector` on the box, polling
FGState / MachineMetrics.LastTherapyUseDateTime / MaskPressure over the encrypted BLE link and
journalling every would-have decision to a SESSIONDETECT.csv. It DRIVES NOTHING — no capture is
started or stopped — so a night of its trace can be compared against the real button usage to
validate the state machine and tune the sustained-Standby debounce before acting mode ships.

READ-ONLY on the AS11: only `establish` + `get_items` (Get 0x43) are used; never Set / Enter* /
SetDateTime. The bleak connect mirrors `capture._cpap_ble_connect` verbatim (imported, not
copied, so the two cannot drift); everything it feeds — establish, cipher, the poll loop — is
unit-tested against fakes.

THE DAEMON MUST BE OFF THE LINK, AND `main` ASKS. The device grants one connection. Until 2026-12-26
the line below said "daemon stopped per link_guard" and nothing called the guard, so a run beside the
daemon failed inside BlueZ with a message about the wrong subsystem. `main` now calls
`link_guard.require_free_link` before it reads the credentials or opens the link.

A POLL WITH NO ANSWER IS ONE EMPTY POLL, NOT THE END OF THE RUN. The link read gives up after its own
timeout, and that error is not an `As11Error`: it ended a run of a whole night at the first slow
answer. It is now "no answer for this poll", the same as a refused read. Each poll also sends ITS OWN
request id (`POLL_RPC_ID_FIRST` and up). With one id for every poll, the late answer to a poll that
timed out answered the NEXT poll, and each later row could be one poll old.

Usage (on the box, daemon stopped per link_guard):
    .venv/bin/python probe_as11_shadow.py [--interval 30] [--count N] [--out SESSIONDETECT.csv]
"""

from __future__ import annotations

import argparse
import asyncio
import itertools
import sys
from time import monotonic

sys.path.insert(0, ".")
import as11_cipher  # noqa: E402
import as11_pull  # noqa: E402
import writers  # noqa: E402
from cpap_supervisor import CPAPSessionSupervisor  # noqa: E402
from cpap_detect import ShadowDetector  # noqa: E402
from link_guard import require_free_link  # noqa: E402

# The read-only DataItems the detector needs each poll: the explicit therapy state, the mask
# pressure corroborator, and the MachineMetrics subtree that carries the LastTherapyUseDateTime
# device-verdict marker.
POLL_ITEMS = ["FGState", "MaskPressure", "MachineMetrics"]

# ONE ID FOR EACH POLL (board #27088). `as11_pull._await_result` skips a reply whose id belongs to no
# open request, so a different id for each poll is the full repair for a late reply: it matches no
# later poll. The count starts far above each fixed id of `as11_pull` (10 to 18), and a run starts
# again at this number because a run opens a new link.
POLL_RPC_ID_FIRST = 1000


async def run_shadow(
    *,
    connect,
    creds,
    out_path,
    interval_s,
    count,
    make_writer=None,
    supervisor=None,
    establish=as11_pull.establish,
    cipher_factory=as11_cipher.make_cipher,
    get_items=as11_pull.get_items,
    mono=monotonic,
    sleep=asyncio.sleep,
):
    """The testable orchestration: open the link, establish the encrypted session, then poll and
    journal. Every hardware seam (`connect`, `establish`, `cipher_factory`, `get_items`, the
    clock and sleep) is injected so the glue is covered without a radio."""
    write, recv_frame, disconnect = await connect()
    writer = None
    try:
        key = await establish(bytes.fromhex(creds["masterPairKey"]), creds["clientId"], write, recv_frame)
        seal, unseal = cipher_factory(key)
        poll_ids = itertools.count(POLL_RPC_ID_FIRST)

        async def read():
            try:
                return await get_items(write, recv_frame, seal, unseal, POLL_ITEMS, rpc_id=next(poll_ids))
            except (as11_pull.As11Error, asyncio.TimeoutError):
                # A failed read, or no answer in time, is unreachable-for-this-tick: never a fabricated
                # state, and never the end of the run.
                return None

        writer = (make_writer or _default_writer)(out_path)
        det = ShadowDetector(
            supervisor or CPAPSessionSupervisor(),
            read=read,
            mono=mono,
            writer=writer,
            poll_interval_s=interval_s,
        )
        polled = {"n": 0}

        def should_stop():
            if count is None:
                return False
            polled["n"] += 1
            return polled["n"] > count

        await det.run(should_stop=should_stop, sleep=sleep)
    finally:
        if writer is not None:
            writer.close()
        await disconnect()


def _default_writer(out_path):  # pragma: no cover - thin ctor over the file-sidecar edge
    return writers.OxyLifeLogWriter(out_path, device="as11-shadow")


async def _connect(ble_addr, hci):  # pragma: no cover - bleak I/O edge, CI has no radio
    from capture import _cpap_ble_connect

    return await _cpap_ble_connect(ble_addr, hci)


async def main(argv=None):
    """The command. `argv` is None on the box, and argparse then reads the command line."""
    from capture import _load_as11_creds

    ap = argparse.ArgumentParser()
    ap.add_argument("--creds", default="as11_creds.json")
    ap.add_argument("--adapter", help="hciN to pin the free radio")
    ap.add_argument("--interval", type=float, default=30.0)
    ap.add_argument("--count", type=int, help="stop after N polls (default: until Ctrl-C)")
    ap.add_argument("--out", default="SESSIONDETECT.csv")
    args = ap.parse_args(argv)
    # Before the credentials and before the link: with the daemon on the link, each later failure
    # describes BlueZ and not the cause. The guard ends the process with the command that frees the link.
    require_free_link()
    creds = _load_as11_creds(args.creds)
    if creds is None:
        print("no AS11 creds — cannot run", file=sys.stderr)
        return 1
    await run_shadow(
        connect=lambda: _connect(creds["ble_addr"], args.adapter),
        creds=creds,
        out_path=args.out,
        interval_s=args.interval,
        count=args.count,
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(asyncio.run(main()))
