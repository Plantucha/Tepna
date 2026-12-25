# tepna-capture — pull_session.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# One-off: pull the O2Ring-S ONBOARD-recorded session(s) off flash over BLE and save the raw bytes as a
# .dat — the same recording the ViHealth Android app syncs on removal. This is the device's own
# backstop record; use it to cross-check the on-the-fly SpO2 CSV the daemon captured live.
#
#   IMPORTANT: the ring holds ONE BLE link — STOP the capture daemon first (fuser -k 8760/tcp) so this
#   script can connect. (No special ATT MTU is required — the negotiated 247 is plenty; the old
#   "needs MTU >= 517" note was a misread placeholder MTU, CORRECTED in oxyii.py 2026-07-18.)
#
#   python pull_session.py --address AA:BB:CC:DD:E0:10 --out ~/tepna-smoketest/captures/stored
#     [--which latest|all|new|<YYYYMMDDhhmmss>]  [--family oxy|ppg]  [--adapter hciX]

from __future__ import annotations
import argparse, asyncio, json, os
from bleak import BleakClient, BleakScanner
from bleak.exc import BleakDeviceNotFoundError
import oxyii

# The OxyII transactional pull layer (acquisition charter G1). `_pull_once` no longer decides "do we
# already have this?" from a lone size-equality check — it drives the append-only inventory ledger and
# the restart-safe plan, so an interrupted transfer is re-queued or explicitly restarted, never silently
# trusted (charter §1). oxy_inventory = the ledger + classify; oxy_restart = the ledger↔disk plan;
# oxy_transfer = the atomic commit primitive; oxy_lifecycle = the daemon-level PULLING state.
import oxy_inventory
import oxy_restart
import oxy_transfer
import oxy_lifecycle
import oxy_presence
import oxy_power
import acq_evidence_o2ring


async def _wait(q: asyncio.Queue, op: int, timeout: float = 20.0):
    """Await the next frame with opcode `op`, skipping interleaved live (0x04) frames.

    Timeout is 20 s, NOT the original 6 s: the ring is genuinely slow to answer file ops — FILE_LIST was
    MEASURED at 4.14 s on real hardware 2026-07-18, so 6 s left almost no margin and any radio contention
    pushed it over. That produced a bare `TimeoutError()` which read like a dead/absent device and sent us
    chasing a phantom MTU fault (the `MTU=23` printed at connect is bleak's PLACEHOLDER — the real
    negotiated MTU is only known after a characteristic is acquired; it is 247 here, not 23)."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while True:
        remain = deadline - loop.time()
        if remain <= 0:
            raise asyncio.TimeoutError(f"no reply to op {op:#x}")
        o, p = await asyncio.wait_for(q.get(), remain)
        if o == op:
            return p


# THE KIND OF EACH LOSS, AND WHETHER A LATER PASS CAN STILL BRING THAT DATA (board #23525). `True` withholds
# the "last pull succeeded" stamp, because the silence of a ring that still holds data is a thing to report.
# The kinds with `False` can come back on every pass over the same ring. If they withheld the stamp, the box
# would send a false alert each day. They stay in the texts and in the log.
LEAVES_DATA = {
    "absent": True,  # the ring never appeared
    "mute": True,  # START got no reply
    "untried": True,  # the pass stopped before these sessions
    "short": True,  # the bytes are not whole, or the resumed file was refused
    "no-size": True,  # the START reply is too short to hold the size, so nothing was asked
    "list-cut": False,
    "refused-id": False,
    "changed": False,
    "bad-size": False,
    "no-trailer": False,
}


def _lose(report, kind, text):
    """Record one loss: its text for the reader, and its kind when that kind leaves data on the ring."""
    report["incomplete"].append(text)
    if LEAVES_DATA[kind]:
        report["left"].append(kind)


# The FILE_START reply opens with the file size as a little-endian u32. A reply shorter than that holds
# no size, and slicing it would read the bytes it has as a SMALLER number: a 2-byte reply of a 392-byte
# file reads as 92 B, passes the plausibility band, and the pull then commits 92 bytes as the session.
START_SIZE_BYTES = 4


def _start_reply_size(meta: bytes) -> int | None:
    """The size a FILE_START reply declares, or None when the reply is too short to hold one."""
    if len(meta) < START_SIZE_BYTES:
        return None
    return int.from_bytes(meta[:START_SIZE_BYTES], "little")


async def pull(
    address,
    out_dir,
    which="latest",
    resume=False,
    adapter=None,
    serial="0000",
    wait=0,
    on_progress=None,
    device_id=None,
    report=None,
):
    """Returns the list of .dat paths written this call (empty if the ring never appeared / no sessions).

    `report` is an optional dict that this call fills: `report["incomplete"]` is a list of texts, one for
    each session or part of the pass that did not end with trusted bytes on disk. An empty list says that
    the disk now holds each session this pass had to bring. The returned list alone cannot say that, because
    a pass that lost sessions returns the ones that landed. `report["left"]` holds the kind of each of those
    losses that leaves data on the ring (`LEAVES_DATA`).

    `serial` is the 4-byte AUTH payload (the portable "0000" default) and nothing else. `device_id` is the
    caller's KNOWN identity of the ring (the daemon's `dev["device_id"]`), used to key the ledger when the
    0xE1 identity read does not answer — see the fallback order in `_pull_once`."""
    os.makedirs(out_dir, exist_ok=True)
    loop = asyncio.get_running_loop()
    deadline = loop.time() + wait
    report = {} if report is None else report
    report["incomplete"], report["left"] = [], []
    while True:
        try:
            return await _pull_once(
                address, out_dir, which, resume, adapter, serial, on_progress, device_id=device_id, report=report
            )
        except BleakDeviceNotFoundError:
            if loop.time() >= deadline:
                print("ring never appeared — wake it (USB charger / press button / re-wear) and rerun.", flush=True)
                _lose(report, "absent", "the ring never appeared")
                return []
            print("ring not seen; scanning again … wear it (finger-in) with the phone app closed.", flush=True)
            await asyncio.sleep(2)


def _write_dat_sidecar(final, meta_j):
    """Write the `<file>.meta.json` sidecar beside the pulled bytes. Never raises into the pull.

    Separated from `_pull_once` for the reason `capture._emit_oxy_live_evidence` is separated from
    `run_oxyii`: the write is then testable without driving a BLE session, and the pump closure is not.
    All three live producers carry this guard, and each docstring states the same reason — the sidecar is
    a REPORT ABOUT the session, so failing to write it must never also cost the session.

    Here the stake is the pull REPORT. `oxy_transfer.commit` has already renamed the bytes into the night
    tree by this point, and `saved_paths.append(final)` runs after this call, so a raise would hide real
    bytes on disk from the API's `new_files`/`sessions` — the operator loses the whole report for a file
    that is there.

    `OSError` only. That is the full disk and the read-only mount this guard exists for, and the CPAP
    write guard (`capture._cpap_acq_evidence_writer`) draws the same line. An unserialisable `meta_j` is a
    defect of ours and owes a raise. A half-written sidecar needs nothing from here: `capture.session_meta`
    reports any read fault as `{"unreadable": True, "reason": ...}` rather than as a session with no
    metadata."""
    try:
        with open(final + ".meta.json", "w") as f:
            json.dump(meta_j, f, indent=2)
    except OSError as e:
        print(f"  ⚠ sidecar write FAILED for {os.path.basename(final)} ({e!r}) — the bytes are unaffected", flush=True)


def stored_dat_name(session: str) -> str:
    """The name of the file that holds the ring's stored `session` (its own start stamp).

    No device id: the ring does not state one over this path, so a reader that asks the name for it
    finds none. `nightqc` pairs these files with the live ones by the stamp and a fit."""
    return f"Wellue_O2Ring-S_{session}_STORED.dat"


async def _pull_once(
    address, out_dir, which, resume, adapter, serial, on_progress=None, lifecycle=None, device_id=None, report=None
):
    report = {} if report is None else report
    report.setdefault("incomplete", [])
    report.setdefault("left", [])
    # ⚠️ `resume` REPLACES what was called `ftype` here. That parameter's value went straight into
    # `file_start_frame`'s trailing u32 — an OFFSET — so the name promised a file type and delivered
    # a seek position. #2313 renamed the frame builder and removed the CLI flag but left THIS
    # parameter, which is how a half-finished rename hides: it was always 0, so nothing broke and
    # nothing pointed at it. The slot is now what it always was, a resume offset, decided per
    # session by `oxy_transfer.resume_strategy`.
    # bluez={"adapter": ...}, not the deprecated bare `adapter=` kwarg (see capture.adapter_kw): when
    # bleak drops the shim the bare form is swallowed as an unknown kwarg rather than raised, so the
    # adapter pin would vanish silently and the pull would run on the wrong radio.
    kw = {"bluez": {"adapter": adapter}} if adapter else {}
    # EARLY-EXIT scan: return the instant the ring advertises. Its burst is short — a fixed-timeout
    # discover() finds it but then the connect window has closed. ADDRESS-ONLY match (standing ruling
    # 2026-08-27; rationale in `capture._connect_scan`'s block and `oxy_presence.is_expected_ring`) —
    # the name OR this line carried until 2026-09-05 let any beacon in range summon a connection.
    device = await BleakScanner.find_device_by_filter(
        lambda d, adv: oxy_presence.is_expected_ring(d.address, address),
        timeout=25,
        **kw,
    )
    if device is None:
        raise BleakDeviceNotFoundError(address, "O2Ring not advertising (finger-in + phone app closed)")

    q: asyncio.Queue = asyncio.Queue()
    reasm = oxyii.Reassembler()

    def on_notify(_h, data):
        for frame in reasm.feed(bytes(data)):
            r = oxyii.decode(frame)
            if r:
                q.put_nowait(r)

    print(f"connecting to {device.address}  {device.name!r} …", flush=True)
    # §9 — the CONNECT bound, named. bleak's own default is the same 30 s; passing it explicitly means
    # the seven phase timeouts are seven declared numbers rather than six plus a library default.
    async with BleakClient(device, timeout=oxy_power.TIMEOUTS.connect_s, **kw) as client:
        # Acquire the REAL ATT MTU before reporting it. On BlueZ bleak returns a placeholder 23 until a
        # characteristic is acquired, so printing mtu_size straight after connect always said "23" and
        # looked like a fatal MTU fault (2026-07-18: cost a long misdiagnosis — the real MTU is 247).
        be = getattr(client, "_backend", None)
        if hasattr(be, "_acquire_mtu"):
            try:
                await be._acquire_mtu()
            except Exception:
                pass  # best-effort: reporting only, never blocks the pull
        # Upstream's hardest-won lesson (nglessner/o2ring-s-protocol): a too-small ATT MTU makes
        # cmd=0xF2 READ_FILE_START fail SILENTLY — zero bytes, no GATT error, just a timeout that reads
        # as "everything works except file transfer". BlueZ auto-negotiates 247 here (sufficient; the
        # 517 in Bumble examples is because Bumble does NOT auto-negotiate), so this should never fire.
        # It is a WARN not a block — if _acquire_mtu threw above we may still hold the placeholder 23,
        # and refusing on that would break a pull BlueZ would otherwise complete. Loud, not fatal.
        _mtu = getattr(client, "mtu_size", None)
        if isinstance(_mtu, int) and _mtu < 200:
            print(
                f"  ⚠ ATT MTU is {_mtu} (<200) — file transfer (cmd=0xF2) may fail silently; "
                f"if the pull times out with 0 bytes, this is why",
                flush=True,
            )
        await client.start_notify(oxyii.OXYII_NOTIFY, on_notify)
        print(f"connected · MTU={_mtu if _mtu is not None else '?'} (post-acquire)", flush=True)

        async def send(frame):
            await client.write_gatt_char(oxyii.OXYII_WRITE, frame, response=False)

        async def refuse_short_start(ts, meta, which):
            """A START reply with no size: a FAILED row whose reported size is null, because the ring
            reported none, then the file is closed and the next session is asked. A `.part` stays."""
            print(
                f"  ⚠ {which} reply holds {len(meta)} byte(s), too short for the "
                f"{START_SIZE_BYTES}-byte size; skipping this session.",
                flush=True,
            )
            oxy_inventory.append_row(
                ledger_path,
                oxy_inventory.make_row(
                    device_id,
                    ts,
                    oxy_inventory.FAILED,
                    reason=f"{which} reply too short: {len(meta)} of {START_SIZE_BYTES} size bytes",
                    # reported_size stays at make_row's null default: the ring reported no size.
                    failure="short_start_reply",
                ),
            )
            _lose(report, "no-size", f"session {ts}: the {which} reply held no size")
            await send(oxyii.file_end_frame())
            await asyncio.sleep(0.3)

        # Auth + setup (mirror the live flow; file ops appear to require the session be opened).
        await send(oxyii.auth_frame(serial))
        await asyncio.sleep(0.5)
        await send(oxyii.setup_frame())
        await asyncio.sleep(0.5)
        # ── DEVICE IDENTITY, recorded per session ─────────────────────────────────────────────────
        # `parse_get_info`'s own docstring says why this matters, and it was never called: *"this
        # device's behaviour is firmware-dependent (the F2 MTU gate differs between 2D010001/2/3), so a
        # capture should record which firmware produced it."* Nothing in the tree recorded the ring's
        # firmware — the only firmware handling anywhere was Polar-side. A capture whose interpretation
        # depends on firmware, and which does not say which firmware, cannot be re-read later with that
        # knowledge.
        #
        # ⚠️ STRICTLY NON-FATAL, and `None` rather than a guess. An identity read must never be able to
        # fail a pull: the recording on flash is the irreplaceable thing here, and a 20 s wait for a
        # nice-to-have is not worth risking it — so this uses a SHORT 6 s bound and swallows everything.
        # A ring that does not answer 0xE1 yields `device_firmware: null`, an honest "not read" rather
        # than a plausible default.
        identity = None
        try:
            await send(oxyii.info_frame())
            identity = oxyii.parse_get_info(await _wait(q, oxyii.OP_GET_INFO, timeout=6.0))
        except Exception as e:  # noqa: BLE001 — see above; never fatal
            print(f"  ⚠ device identity not read ({e!r}) — continuing; firmware will be null", flush=True)
        if identity:
            print(f"device: firmware={identity.get('firmware')!r} serial={identity.get('serial')!r}", flush=True)
        # The recording's stable identity is (device id, session stamp) — never a stamp alone (a stamp is
        # the ring's drifting RTC, and two rings could share one). The device id is the identity read's
        # serial when we got one; when 0xE1 did not answer it falls back to the identity the CALLER
        # already knows (the daemon's `dev["device_id"]`), else the address — so a ledger row can still
        # be keyed rather than dropped, and keyed the SAME way the last pull keyed it.
        # ⚠️ NEVER the auth `serial`. It is the 4-byte "0000" protocol default, not an identity, and
        # until 2026-09-05 it was the fallback: on vigil a 0xE1 timeout (3 of 75 pulls) re-keyed the
        # ledger as `0000/<stamp>`, `oxy_restart.plan` found no COMMITTED row under that key, and the
        # same session was pulled AGAIN four minutes after "committed and unchanged on disk — skipping"
        # (2026-08-29 22:24, 2026-08-30 21:23) — and its good sidecar (`device_serial: 2592302100`)
        # was overwritten with a null one. A transient read failure must not change a stable key.
        device_id = (identity or {}).get("serial") or device_id or address

        # 1) list recorded sessions
        await send(oxyii.file_list_frame())
        listing = await _wait(q, oxyii.OP_FILE_LIST)
        sessions = oxyii.parse_file_list(listing)
        print(f"recorded sessions on flash ({len(sessions)}): {sessions}", flush=True)
        # The reply opens with a count of its own. A slot that is cut or malformed is dropped by the parser,
        # so without this line a session that the ring declared left no trace. A reply with no count byte
        # declared nothing, and that is not a count of zero.
        declared = listing[0] if listing else None
        if declared != len(sessions):
            cut = f"the session list is cut: the ring declared {declared}, and {len(sessions)} could be read"
            print(f"  ⚠ {cut}", flush=True)
            _lose(report, "list-cut", cut)
        if not sessions:
            print("no sessions found — nothing to pull.", flush=True)
            return []

        saved_paths = []
        # The flash list is NOT chronologically ordered, so "latest" must pick the max stamp, not [-1].
        # Session stamps are YYYYMMDDhhmmss → lexical max == chronological latest.
        if which == "new":
            # LEDGER DIFF, and it is computed HERE because this is the one place that already holds
            # both halves — the flash list from the frame just sent, and the ledger read below. A
            # caller computing it would need its own connection to list the ring, which is the cost
            # this scope exists to avoid.
            targets = oxy_inventory.undrained(
                oxy_inventory.load_rows(os.path.join(out_dir, "inventory.jsonl")), sessions
            )
        else:
            targets = sessions if which == "all" else ([max(sessions)] if which == "latest" else [which])
        safe_root = os.path.abspath(out_dir) + os.sep

        # ── THE TRANSACTIONAL PULL (OxyII acquisition charter G1) ─────────────────────────────────────
        # Every state transition is recorded in an append-only ledger beside the night files, and
        # oxy_restart.plan() reads that ledger against what is actually on disk to decide, per session,
        # whether the bytes we already hold can be trusted. This REPLACES the old lone "same-size .dat on
        # disk → skip" heuristic (which trusted size equality — the exact failure the charter names): the
        # skip is now a property of the ledger (a COMMITTED row whose bytes still match), and the plan can
        # also recover a verified-but-never-committed file without re-pulling it over the slow BLE link.
        ledger_path = os.path.join(out_dir, "inventory.jsonl")
        # The tolerance is read, not assumed. `load_rows` skips a line it cannot parse, which is right
        # for an append-only history, and until now it dropped that line without telling anyone. The
        # plan below decides per session whether bytes already on disk can be trusted, so a history
        # that lost rows is a plan built on less than it reports. One line, and the pull continues.
        ledger_stats: dict = {}
        rows = oxy_inventory.load_rows(ledger_path, ledger_stats)
        if ledger_stats.get("skipped"):
            print(
                f"  ⚠ ledger: {ledger_stats['skipped']} unreadable line(s) beside "
                f"{ledger_stats['kept']} row(s) — the plan reads a PARTIAL history",
                flush=True,
            )

        # PRE-PASS: apply the containment + stamp guards ONCE (unchanged behaviour — an escaping or
        # non-stamp `which` is dropped here and never becomes a path), and build the two maps plan() needs:
        # identity → finished-.dat size, and identity → leftover-.part size.
        disk_listing: dict[str, int] = {}
        part_files: dict[str, int] = {}
        planned_targets = []
        for ts in targets:
            # `ts` (from `which=<specific>` — e.g. the LAN webmon /api/pull body — or the ring's file-list)
            # is an untrusted value that becomes a filesystem path below. CONTAINMENT GUARD: the resolved
            # path must stay INSIDE out_dir, so a traversal id such as `../..` can never make the pull read
            # or write outside it (py/path-injection). This standalone abspath+startswith check is the
            # sanitizer the flow analysis recognizes; the stamp-shape check is a second, cheaper reject.
            path = os.path.abspath(os.path.join(out_dir, stored_dat_name(ts)))
            if not path.startswith(safe_root):
                print(f"  ⚠ session id {ts!r} escapes the output dir — skipping.", flush=True)
                _lose(report, "refused-id", f"session id {ts!r} was refused")
                continue
            if not (ts.isdigit() and 8 <= len(ts) <= 14):
                print(f"  ⚠ implausible session id {ts!r} — skipping.", flush=True)
                _lose(report, "refused-id", f"session id {ts!r} was refused")
                continue
            ident = oxy_inventory.identity(device_id, ts)
            part = path + ".part"
            if os.path.exists(path):
                disk_listing[ident] = os.path.getsize(path)
            if os.path.exists(part):
                part_files[ident] = os.path.getsize(part)
            planned_targets.append((ts, ident, path, part))

        planned = oxy_restart.plan(rows, disk_listing, part_files)

        # G4 lifecycle: the daemon's acquisition is PAUSED_FOR_PULL while this owns the ring's one BLE
        # link, and PULLING while it moves bytes. The pull path is this state's only emitter; the edges
        # are threaded through LEGAL_TRANSITIONS (NOT_SEEN → PAUSED_FOR_PULL → PULLING), never forced.
        lifecycle = lifecycle or oxy_lifecycle.OxyLifecycle()
        lifecycle.device_id = device_id
        lifecycle.to(oxy_lifecycle.OxyState.PAUSED_FOR_PULL, "stored-session pull owns the link")
        lifecycle.to(oxy_lifecycle.OxyState.PULLING, "autopull: reading stored recordings off flash")

        # A START THAT GETS NO REPLY COSTS ITS OWN SESSION, NOT THE PASS. The wait used to raise out of the
        # loop, so one session the ring would not open hid every session after it, on every pass.
        #
        # `owed` counts the STARTs of this connection that no reply answered. The ring does not number its
        # replies, so a late one would give its size to the next session: a file of the wrong length, which
        # two passes can read the same way and then commit. The ring answers in order. Thus `_start` sends
        # one more START for each one owed and takes the LAST reply, which only this session can have caused.
        owed = 0
        mute_run = 0
        untried = 0
        mutes: list = []

        async def _start(ts, offset, sends=None):
            nonlocal owed
            for _ in range(sends or owed + 1):
                await send(oxyii.file_start_frame(ts, offset))
                try:
                    meta = await _wait(q, oxyii.OP_FILE_START)
                except asyncio.TimeoutError:
                    owed += 1
                    raise
            return meta

        async def _mute(ts, part):
            nonlocal mute_run
            mute_run += 1
            mutes.append(ts)
            _lose(report, "mute", f"session {ts}: no reply to START")
            print(f"  ⚠ {ts}: the ring gave no reply to START — skipping this session.", flush=True)
            oxy_inventory.append_row(
                ledger_path,
                oxy_inventory.make_row(
                    device_id,
                    ts,
                    oxy_inventory.FAILED,
                    reason="no reply to START",
                    path=part,
                    failure="start_unanswered",
                ),
            )
            await send(oxyii.file_end_frame())
            await asyncio.sleep(0.3)

        for ts, ident, path, part in planned_targets:
            # INTACT — the ledger says COMMITTED and the bytes on disk still match: the ONLY do-nothing.
            # This is the old size-equality skip, now grounded in a validated ledger row rather than in the
            # file's size alone. Not added to saved_paths: the return value is what this call actually WROTE.
            if oxy_restart.is_trusted(planned, ident):
                print(f"  {ts}: committed and unchanged on disk — skipping download.", flush=True)
                continue
            # QUARANTINE — the bytes changed under a verified/committed row. Re-pulling would destroy the
            # evidence and trusting would launder it, so neither happens: a human decides.
            if ident in planned[oxy_restart.QUARANTINE]:
                print(
                    f"  ⚠ {ts}: size changed under a verified record — quarantined; a human decides. Skipping.",
                    flush=True,
                )
                _lose(report, "changed", f"session {ts}: its file changed after it was verified, and a human decides")
                continue
            # COMMIT — verified but never committed: the kill-window between the atomic rename and the
            # ledger write. commit() renames BEFORE recording, so the finished bytes are already at the
            # final path; recovery is to RECORD the COMMITTED row, not to re-pull a recording we have.
            if ident in planned[oxy_restart.COMMIT]:
                oxy_inventory.append_row(
                    ledger_path,
                    oxy_inventory.make_row(
                        device_id,
                        ts,
                        oxy_inventory.COMMITTED,
                        reason="verified but never committed — commit recorded on restart",
                        size=disk_listing.get(ident),
                        # What the RING reported, from the row that verified it. The disk size is not
                        # that number; a history with no reported size gives null.
                        reported_size=(oxy_inventory.current(rows).get(ident) or {}).get("reported_size"),
                        path=path,
                    ),
                )
                saved_paths.append(path)
                print(f"  {ts}: verified but never committed — commit recorded (no re-pull).", flush=True)
                continue

            # TWO MUTE SESSIONS IN A ROW IS A DEAD LINK, not two bad sessions. Each further one would cost a
            # full wait while live capture is paused. The arms above need no radio, so they still run.
            if mute_run == 2:
                untried += 1
                continue

            # REPULL / new → download it. DISCOVERED the moment we act on the listing; every later
            # transition is recorded too, so a crash between any two is diagnosable from the ledger alone.
            oxy_inventory.append_row(
                ledger_path,
                oxy_inventory.make_row(device_id, ts, oxy_inventory.DISCOVERED, reason="listed on flash", path=path),
            )
            print(f"\n── session {ts} ──", flush=True)
            # ── RESUME OR RE-SERVE ────────────────────────────────────────────────────────────
            # The decision lives in ONE place (oxy_transfer.resume_strategy, brief §5) and this is
            # the caller that finally asks it. It was written months ago and reachable only from the
            # pure planner; the download loop below always sent offset 0, so the whole policy was
            # unreachable from the path that moves bytes.
            #
            # A first START is still sent at offset 0: the ring's reported SIZE is the input
            # `resume_strategy` needs, and it arrives in the START reply. So the sequence is
            # ask-at-0 → decide → re-START at the offset if resuming. That costs one extra START on
            # a resume and keeps the decision fed by a measurement rather than by the file on disk.
            try:
                meta = await _start(ts, 0)
            except asyncio.TimeoutError:
                await _mute(ts, part)
                continue
            size = _start_reply_size(meta)
            if size is None:
                mute_run = 0  # a reply with no size is still a reply
                await refuse_short_start(ts, meta, "START")
                continue
            print(f"  size = {size} bytes  (meta {meta[:16].hex()})", flush=True)
            if not (0 < size < 50_000_000):
                # NOT "try a different --ftype": that argument is this frame's OFFSET, so every
                # value of it asked the OXIMETRY family to start mid-file. If a stored raw-PPG file
                # is what is wanted, it lives behind a different COMMAND FAMILY (0x06-0x09).
                print(
                    f"  ⚠ implausible size ({size}) from the oximetry store; skipping. This is not "
                    f"a file-type argument — see --family.",
                    flush=True,
                )
                oxy_inventory.append_row(
                    ledger_path,
                    oxy_inventory.make_row(
                        device_id,
                        ts,
                        oxy_inventory.FAILED,
                        reason=f"implausible reported size {size}",
                        reported_size=size,
                        failure="implausible_size",
                    ),
                )
                _lose(report, "bad-size", f"session {ts}: implausible size {size}")
                mute_run = 0  # a bad answer is still an answer
                await send(oxyii.file_end_frame())
                await asyncio.sleep(0.3)
                continue

            oxy_inventory.append_row(
                ledger_path,
                oxy_inventory.make_row(
                    device_id, ts, oxy_inventory.DOWNLOADING, reason="transfer in flight", reported_size=size, path=part
                ),
            )

            have = os.path.getsize(part) if os.path.exists(part) else 0
            plan = oxy_transfer.resume_strategy(have, size, allow_resume=bool(resume))
            data = bytearray()
            off = 0
            resumed_from = 0
            if plan.mode == oxy_transfer.RESUME and 0 < plan.offset < size:
                # SEEK THE RING, not just the file. A resume that repositions the local writer but
                # keeps asking the ring from 0 would re-download everything and then splice it at
                # the wrong place — the "right size, silently corrupt" failure §5 names.
                try:
                    reply = await _start(ts, plan.offset)
                except asyncio.TimeoutError:
                    print(f"  ⚠ resume START at {plan.offset} got no reply — re-serving from 0.", flush=True)
                    plan = oxy_transfer.Resume(oxy_transfer.RESTART, 0, "resume START unanswered")
                    try:
                        # One send: a late reply here is to this session's own seek, and the size is known.
                        reply = await _start(ts, 0, sends=1)
                    except asyncio.TimeoutError:
                        await _mute(ts, part)
                        continue
                # The second START is a reply like the first: one with no size is not an answer, so the
                # session is refused here too, and the `.part` is kept for the next pass.
                if _start_reply_size(reply) is None:
                    mute_run = 0
                    await refuse_short_start(ts, reply, "resume START")
                    continue
            mute_run = 0
            if plan.mode == oxy_transfer.RESUME and 0 < plan.offset < size:
                with open(part, "rb") as fh:
                    data += fh.read(plan.offset)
                # ⚠️ READ EXACTLY `offset` BYTES, never the whole file. A stale `.part` LONGER than
                # the resume point would otherwise contribute its tail, which is the splice
                # oxy_transfer.download's `truncate` exists to prevent — the same defect one layer
                # up, and it would not be caught by that module's control.
                off = resumed_from = len(data)
                print(f"  resuming at {off}/{size} B ({plan.reason})", flush=True)
            else:
                print(f"  full serve: {plan.reason}", flush=True)
            try:
                while off < size:
                    await send(oxyii.file_data_frame(off))
                    try:
                        chunk = await _wait(q, oxyii.OP_FILE_DATA)
                    except asyncio.TimeoutError:
                        print(f"  ⚠ timeout at offset {off}/{size}; stopping.", flush=True)
                        break
                    if not chunk:
                        break
                    data += chunk
                    off += len(chunk)
                    if off % (512 * 40) < len(chunk):
                        print(f"  {off}/{size} ({100 * off // size}%)", flush=True)
                        if on_progress:
                            try:
                                on_progress(off, size)  # a UI hook must never break the transfer
                            except Exception:
                                pass  # ...which is the whole reason: the caller loses a readout,
                                # not the recording
                await send(oxyii.file_end_frame())
            except BaseException:
                # A DEAD LINK makes `send` raise, and an abort deadline cancels the wait. Either one leaves
                # this loop with bytes in memory, so they go to disk before the error goes up. A longer
                # `.part` from an earlier pass stays: this pass knows less than it does. The ledger still
                # says DOWNLOADING, which every reader treats as PARTIAL.
                if len(data) > have:
                    with open(part, "wb") as f:
                        f.write(data)
                raise
            await asyncio.sleep(0.3)

            # AN INCOMPLETE DOWNLOAD MUST NOT OCCUPY THE FINAL PATH. The loop above `break`s on a
            # mid-transfer timeout, and this used to write the short buffer straight to `<session>.dat`
            # and report it in `saved_paths` — reproduced 2026-08-05: a timeout at offset 512 of 3002
            # left a 512-byte .dat that is indistinguishable, to anything globbing *.dat, from a
            # complete session. The sidecar did record `bytes` vs `declared_size`, so the truth was
            # written down; it just was not where a consumer looks. Same shape as §C5 one module over.
            #
            # So: land it under `.part` and RENAME (oxy_transfer.commit — atomic rename + dir fsync) only
            # when the byte count matches what the device declared, so a reader sees either no file or a
            # complete one — never a growing prefix. A short pull keeps its `.part` (the bytes are not
            # thrown away), lands a PARTIAL ledger row rather than COMMITTED, and the next run re-downloads
            # it because oxy_restart.plan() classifies a PARTIAL-with-.part as REPULL.
            complete = len(data) >= size
            with open(part, "wb") as f:
                f.write(data)
            # ── A RESUMED FILE MUST EARN ITS COMMIT ──────────────────────────────────────────────
            # 🔴 A CLEAN PULL AND A RESUMED PULL ARE NOT EQUALLY TRUSTED, and treating them alike is
            # the whole risk §5 weighs. A clean pull's failure mode is SHORT — visible in the byte
            # count. A resumed pull's failure mode is a file of exactly the right size whose middle
            # is wrong, which no length check can see. So a resumed file is validated before it is
            # allowed to become a recording, and a failure DISCARDS the `.part` and re-serves from
            # zero rather than committing bytes nobody vouched for.
            #
            # The predicate is the existing trailer parse — unchanged, and deliberately not a new
            # one: inventing a second notion of "complete" here would let the two disagree.
            if complete and resumed_from:
                vr = oxy_transfer.verify(part, size, oxyii.parse_oxy_trailer)
                if not vr.ok:
                    print(
                        f"  ⚠ resumed file failed verification ({vr.reason}) — discarding the "
                        f".part and re-serving from 0 on the next pass.",
                        flush=True,
                    )
                    oxy_inventory.append_row(
                        ledger_path,
                        oxy_inventory.make_row(
                            device_id,
                            ts,
                            oxy_inventory.FAILED,
                            reason=f"resume rejected: {vr.reason}",
                            reported_size=size,
                            path=part,
                        ),
                    )
                    # DISCARD, not keep. A `.part` that failed verification would otherwise be the
                    # input to the NEXT resume, which would splice onto known-bad bytes and could
                    # verify by luck the second time. Re-serving costs one acquisition; keeping it
                    # risks a plausible corrupt recording, and that asymmetry is the whole of §5.
                    try:
                        os.remove(part)
                    except OSError:
                        pass  # best-effort: the next pass re-serves regardless, since the ledger
                        # row above already says FAILED rather than PARTIAL
                    _lose(report, "short", f"session {ts}: the resumed file was refused ({vr.reason})")
                    continue
            # T3 — LAST BYTE RECEIVED (brief §11/§23). `VERIFYING` means exactly "bytes complete on disk,
            # validation in flight", so it is emitted ONLY for a complete transfer: a short pull's bytes are
            # NOT complete, and a VERIFYING row for one would assert the very completeness the classify call
            # below is about to deny. Without this row T3 and T4 share the classify row's single `at`, so
            # `T4 - T3` — whether verification costs anything at all — is not merely unknown but uncomputable.
            #
            # Safe by construction against the crash it introduces: `current()` is LAST-ROW-WINS by position,
            # so a following VERIFIED supersedes this; and a crash in between leaves VERIFYING as the latest
            # row, which `reconcile` sends to `repull` (it is not in `(VERIFIED, COMMITTED)`). That is the
            # same outcome a crash one line earlier already produced under DOWNLOADING — this only says
            # WHERE it happened, which is what these states are for.
            if complete:
                oxy_inventory.append_row(
                    ledger_path,
                    oxy_inventory.make_row(
                        device_id,
                        ts,
                        oxy_inventory.VERIFYING,
                        reason="bytes complete, validating",
                        size=len(data),
                        reported_size=size,
                        path=part,
                    ),
                )
            # CLASSIFY the received bytes against the ring's reported size AND the Format-A finalisation
            # trailer, and record the verdict. A file reaches VERIFIED only when the trailer parses; a
            # right-sized-but-unfinalised one is PARTIAL — known, recorded, re-pullable — never silently
            # trusted (the ring can report full size before the trailer flushes, so size is not enough).
            state, reason = oxy_inventory.classify(bytes(data), size, oxyii.parse_oxy_trailer)
            sha = oxy_inventory.sha256_bytes(bytes(data))
            # RIGHT SIZE, NO TRAILER: HELD, not committed, until the ring serves the same bytes twice. A
            # reply is matched by opcode alone, and the ring does not number its replies, so one that
            # arrives after its wait expired becomes the first chunk of the NEXT session. That file has the
            # declared size, holds another session's bytes and has lost its trailer. A second transfer of
            # such a file reads different bytes. A session that the ring never finalised reads the same
            # bytes, so it commits then, and no session crosses the link on every pass.
            held = (oxy_inventory.current(rows).get(ident) or {}).get("sha256")
            accepted = complete and (state == oxy_inventory.VERIFIED or sha == held)
            if complete and not accepted:
                reason = f"{reason}; held until a second transfer reads the same bytes"
            oxy_inventory.append_row(
                ledger_path,
                oxy_inventory.make_row(
                    device_id, ts, state, reason=reason, size=len(data), reported_size=size, sha256=sha, path=part
                ),
            )
            if accepted:
                oxy_transfer.commit(part, path)  # atomic rename + dir fsync (was os.replace)
                oxy_inventory.append_row(
                    ledger_path,
                    oxy_inventory.make_row(
                        device_id,
                        ts,
                        oxy_inventory.COMMITTED,
                        reason="atomically committed into the night tree",
                        size=len(data),
                        reported_size=size,
                        sha256=sha,
                        path=path,
                        # WHAT THE CLASSIFIER SAID, carried onto the row that wins. `complete` is a
                        # byte count and `state` is the verdict, and the two disagree on exactly one
                        # input: a file of the declared size whose trailer never parsed. That file is
                        # committed on purpose (see the COMMITTED comment in oxy_inventory), so the
                        # honest part is saying so HERE — `current()` is last-row-wins, and the
                        # PARTIAL row two statements up is not what a consumer reads.
                        classified=state,
                    ),
                )
            elif complete:
                _lose(
                    report, "no-trailer", f"session {ts}: no trailer, held until a second transfer reads the same bytes"
                )
                print(
                    f"  ⚠ NO TRAILER: {len(data)}/{size} bytes — kept as {os.path.basename(part)}, "
                    f"NOT written as a session. The next pull reads it again.",
                    flush=True,
                )
            else:
                _lose(report, "short", f"session {ts}: {len(data)} of {size} bytes")
                print(
                    f"  ⚠ INCOMPLETE: {len(data)}/{size} bytes — kept as {os.path.basename(part)}, "
                    f"NOT written as a session. The next pull re-downloads it.",
                    flush=True,
                )
            hdr = bytes(data[:10]).hex()
            fmt_a = data[:2] == b"\x01\x03"
            # Three facts of this sidecar are `null` when nothing read them. The count uses the Format-A
            # layout, so another format or a file with no room for one sample has no count. `finalized`
            # is false only after a look for the trailer, and that look is for Format A only.
            n_samples = (len(data) - 10 - 48) // 3 if fmt_a and len(data) > 58 else None
            # The ring's OWN session summary, parsed from the Format-A trailer (oxyii.parse_oxy_trailer):
            # an independent cross-check on OxyDex's avg/min SpO2 + desat counts from the same bytes, and
            # `finalized` — the reliable "complete" predicate, since the device can report full size via
            # cmd=0xF2 before the trailer flushes (size-equality is not enough). None when unfinalised.
            summary = oxyii.parse_oxy_trailer(data) if fmt_a else None
            meta_j = {
                "session": ts,
                "bytes": len(data),
                "declared_size": size,
                # Which firmware produced these bytes. None when 0xE1 did not answer — see the
                # identity read above; "not read" and "old firmware" are different facts.
                "device_firmware": (identity or {}).get("firmware"),
                "device_serial": (identity or {}).get("serial"),
                "header": hdr,
                "format_a": fmt_a,
                "approx_samples": n_samples,
                "finalized": bool(summary) if fmt_a else None,
                "device_summary": summary,
                "trailer": bytes(data[-48:]).hex() if len(data) >= 48 else None,
            }
            # The sidecar rides whichever file actually exists, so a `.part` is still explained.
            final = path if accepted else part
            # ACQUISITION EVIDENCE CONTRACT (ACQ-EVIDENCE-CONTRACT-2026-08-24-BRIEF): generalize this
            # sidecar into the canonical envelope, assembled from the facts already computed above
            # (state/sha/trailer). validation/completeness stay HONEST — no oxy_transfer.verify() is
            # wired into this landed path, so validation derives from the oxy_inventory state at the
            # coarser "size+finalised" depth, and clock/observed-duration facts are UNKNOWN until the
            # live path co-observes them. When G1's verify wires in, the envelope gains the deeper depth.
            # THE ENVELOPE MUST NEVER COST THE PULL ITS SIDECAR. The bytes are already committed and
            # `meta_j` above already explains them, so an assembler fault — an undeclared word now
            # refuses at construction — logs and leaves the rest of the sidecar intact. The four other
            # production producers each carry this guard; this one was the exception.
            try:
                # The row comes from `make_row`, the builder the seven ledger writes above use, and not
                # from a hand-typed dict. `assemble_dat` reads every key with `.get`, so a misspelt key
                # in a literal published `null` for a fact the pull had just measured, and nothing
                # raised. A misspelt keyword here is a TypeError, which the guard below reports.
                _acq_row = oxy_inventory.make_row(device_id, ts, state, size=len(data), sha256=sha, path=final)
                meta_j["acquisition_evidence"] = acq_evidence_o2ring.assemble_dat(
                    _acq_row,
                    trailer=summary,
                    clock_status=acq_evidence_o2ring.clock_status_for_dat(summary),
                ).to_dict()
            except Exception as e:  # noqa: BLE001 — the report never damages the pull it describes
                print(f"  ⚠ acquisition-evidence envelope failed for {ts} ({e!r}) — bytes unaffected", flush=True)
            _write_dat_sidecar(final, meta_j)
            # REPORT IT EITHER WAY — under the name that says which it is. Returning nothing for a
            # short pull would hide real bytes from the operator: `saved_paths` feeds the API's
            # `new_files`/`sessions`, and the prior design deliberately surfaced partials there ("the
            # data is real"). That intent is kept; what changes is that the caller now sees
            # `<session>.dat.part`, so truncation is legible from the FILENAME instead of only from a
            # sidecar field every consumer has to remember to read.
            saved_paths.append(final)
            print(
                f"  {'saved' if accepted else 'partial'} {len(data)} bytes → {final}\n"
                f"  header={hdr} format_a={fmt_a} ~{n_samples} samples",
                flush=True,
            )
        if untried:
            _lose(report, "untried", f"the pass stopped after two mute sessions, with {untried} session(s) not tried")
            print(f"  ⚠ two sessions in a row gave no reply — {untried} session(s) not tried.", flush=True)
        # NOTHING LANDED AND THE RING WAS MUTE: that is a failed pull, and the caller counts it as one.
        if mutes and not saved_paths:
            raise asyncio.TimeoutError(f"no reply to START for session(s) {', '.join(mutes)}")
        # Back to PAUSED_FOR_PULL: the bytes are handled, but this call still holds the link until the
        # BleakClient context exits below (PULLING → PAUSED_FOR_PULL is a legal edge).
        lifecycle.to(oxy_lifecycle.OxyState.PAUSED_FOR_PULL, "pull complete — releasing the link")
        return saved_paths


async def probe_ppg_list(address, adapter=None, serial="0000"):
    """FIRST CONTACT with the stored raw-PPG family (0x06-0x09): send LIST, record what comes back.

    A PROBE, not a pull. It sends exactly ONE family frame — `ppg_file_list_frame()`, cmd 0x06 — and no
    START/DATA/END, so nothing is read off flash and nothing on the device is altered. Never 0xE3/0xEE.

    ⚠️ IT DOES NOT PARSE THE REPLY, and that is the point. `oxyii` has `parse_file_list` for the OXY
    family and nothing for this one, because the layout has never been observed — this is the run that
    observes it. Interpreting the bytes with the oxy parser would manufacture a "confirmed protocol" out
    of an assumption, which is the exact collapse the dry-path guard exists to prevent. So: raw hex,
    length, and the opcode that answered. A parser comes AFTER someone reads this output.

    The auth + setup preamble mirrors the live flow, as `pull` does — the daemon sends the same two
    frames on every connect, so they are the ordinary way to open a session, not an escalation."""
    # `bluez={"adapter": ...}`, NOT the bare `adapter=` kwarg: bleak shims the latter today with a
    # warning, and when the shim goes it will be SWALLOWED rather than raise — the pin would vanish
    # silently and the probe would quietly use the wrong radio. `test_no_bare_bleak_adapter_kwarg`
    # gates this, and caught exactly that in the first draft of this function.
    kw = {"bluez": {"adapter": adapter}} if adapter else {}
    device = await BleakScanner.find_device_by_address(address, timeout=10.0, **kw)
    if device is None:
        print(f"probe: {address} is not advertising — nothing to probe", flush=True)
        return None
    reasm = oxyii.Reassembler()
    seen: list = []

    def on_notify(_h, data):
        for frame in reasm.feed(bytes(data)):
            r = oxyii.decode(frame)
            if r:
                seen.append(r)

    async with BleakClient(device, timeout=oxy_power.TIMEOUTS.connect_s, **kw) as client:
        await client.start_notify(oxyii.OXYII_NOTIFY, on_notify)
        await client.write_gatt_char(oxyii.OXYII_WRITE, oxyii.auth_frame(serial), response=False)
        await asyncio.sleep(0.5)
        await client.write_gatt_char(oxyii.OXYII_WRITE, oxyii.setup_frame(), response=False)
        await asyncio.sleep(0.5)
        frame = oxyii.ppg_file_list_frame()
        print(f"probe: sending cmd 0x{oxyii.OP_PPG_FILE_LIST:02x} LIST  {frame.hex()}", flush=True)
        seen.clear()
        await client.write_gatt_char(oxyii.OXYII_WRITE, frame, response=False)
        # Collect for a fixed window rather than awaiting ONE opcode: an unprobed family may answer with
        # an opcode we do not predict, or not at all, and "nothing came back" is itself the finding.
        await asyncio.sleep(8.0)
        await client.stop_notify(oxyii.OXYII_NOTIFY)

    live = sum(1 for op, _ in seen if op == oxyii.OP_LIVE)
    other = [(op, pl) for op, pl in seen if op != oxyii.OP_LIVE]
    print(f"probe: {len(seen)} frame(s) in 8 s — {live} live (0x04), {len(other)} other", flush=True)
    for op, pl in other:
        print(f"  op=0x{op:02x}  len={len(pl)}  {pl.hex()}", flush=True)
    if not other:
        print("  NO non-live reply — the ring ignored cmd 0x06, or answers on a channel we do not read", flush=True)
    return other


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--address", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--which", default="latest", help="latest | all | new | <YYYYMMDDhhmmss>")
    # `--ftype` is GONE rather than deprecated in the CLI: it never did what its name said, and a
    # flag that silently means "byte offset" is worse than one that errors. argparse rejects it.
    ap.add_argument(
        "--family",
        choices=("oxy", "ppg"),
        default="oxy",
        help="which stored-file COMMAND FAMILY to speak: oxy (0xF1-0xF4, the default and "
        "the only probed one) or ppg (0x06-0x09, stored raw PPG, UNPROBED)",
    )
    ap.add_argument(
        "--list", action="store_true", help="list the store and exit — the dry path, sends no START/DATA frames"
    )
    ap.add_argument("--adapter", default=None, help="BlueZ adapter e.g. hci1 (omit = default)")
    ap.add_argument("--serial", default="0000")
    ap.add_argument("--wait", type=int, default=0, help="seconds to keep retrying if the ring is asleep")
    # THE GUARD BELOW STAYS THE DEFAULT. This flag is the owner-authorised first contact and nothing
    # else: it sends ONE frame (cmd 0x06 LIST) and records the raw reply. Deleting the refusal instead
    # of gating past it would make every future `--family ppg` run a live probe by accident, which is
    # what the refusal was written to prevent.
    ap.add_argument(
        "--probe-ppg-list",
        action="store_true",
        help="OWNER-AUTHORISED FIRST CONTACT: send cmd 0x06 LIST to the raw-PPG family and "
        "print the raw reply. Sends no START/DATA/END; writes nothing to the ring",
    )
    a = ap.parse_args()
    if a.probe_ppg_list:
        asyncio.run(probe_ppg_list(a.address, a.adapter, a.serial))
        raise SystemExit(0)
    if a.family == "ppg":
        # DRY PATH ONLY. The frames exist and are tested; nothing has ever sent them to a ring, and
        # the first probe is owner-authorised separately. Refusing here keeps "the code exists" and
        # "the protocol is confirmed" from collapsing into each other.
        print(
            "--family ppg: the stored raw-PPG family (0x06-0x09) is built and UNPROBED. The first "
            "ring contact is owner-authorised separately; no frame is sent.",
            flush=True,
        )
        if a.list:
            print(f"  would send: {oxyii.ppg_file_list_frame().hex()}", flush=True)
        raise SystemExit(0)
    # THE EXIT CODE IS THE PART A SCRIPT READS, and it read 0 for a pass that lost sessions.
    report: dict = {"incomplete": []}
    asyncio.run(pull(a.address, a.out, a.which, 0, a.adapter, a.serial, a.wait, report=report))
    if report["incomplete"]:
        print("INCOMPLETE — do not erase the ring on this run:", flush=True)
        for why in report["incomplete"]:
            print(f"  · {why}", flush=True)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
