# tepna-capture — seal_audit.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""THE NIGHTLY SEAL AUDIT — CAPTURE-NIGHT-SEAL §6 ("a nightly verify over the outbox and the archive, log
kept, reporting only on state change").

`sealbox.seal_or_reissue` verifies each seal once, at the write, and records the written file's sha256 in
the PASS object beside it (`<seal>.verdict.json`). This audit runs later, from its own timer, and asks one
question: does every seal still hold the bytes that were verified?

  · CHEAP WHEN NOTHING MOVED. Each `*.tepna` is hashed by streaming (constant memory). A hash equal to the
    write-time PASS hash is verified BY IDENTITY: the reader is deterministic over the same bytes and the
    same keys, so a re-decrypt would only repeat the answer. A 916 MB seal costs one read, not the
    ~2 GB peak of a full unseal.
  · FULL READER OTHERWISE. A seal with no write-time hash, or a different one, goes through
    `unseal.verdict` with the card key its header names and the box key's fingerprint as the pin. The
    reader names the refusal kind (`manifest`, `oxum`, `revision`, …). A copy in an archive directory is
    held against the OUTBOX seal of the same name: its hash is the reference, and the outbox revision is
    the `known_revision`, so a stale copy is refused as `revision`. An archive copy with no outbox
    revision to hold it against has no revision floor: the outbox holds no readable write-time record for
    the name. The record alone is enough: retention can remove an old seal and leave its record. A reader PASS on it reads `unreferenced` (not judged): a stale
    copy cannot be told from a current one.
  · ONE PAIR OF BYTES. The seal is hashed again after the reader. A digest that moved means the hash
    and the verdict judged different bytes, so the entry reads `unknown`, never `verified`.
  · REPORTS ONLY ON STATE CHANGE. The state of every seal is kept in `<root>/seal-audit/state.json`. A
    line goes to `<root>/seal-audit/log.jsonl` and to stdout (the journal) only when a seal appears,
    vanishes, or changes state, reason or bytes. A quiet night writes the state and the verdict, and prints nothing.
  · AN UNAVAILABLE AUDIT DIRECTORY IS NOT A VANISHED SEAL. A directory in `seal.audit_dirs` that does
    not exist, or that exists and lists no seal, keeps its stored entries in the state file, and the
    verdict names it (UNKNOWN at best). An unmounted share leaves its empty mountpoint behind, so an
    empty directory is the common shape of a lost archive. The run reports the change once, on the
    night the directory goes unavailable, and once on the night it comes back. An absent outbox on a
    new box still holds no seals.
  · ONE `tepna.verdict/1` per run (`gate: seal-audit`) at `<root>/seal-audit/latest.verdict.json`.

Read-only on everything it audits: it never creates a key (a missing key is NOT_RUN, never a fresh key
that would break every pinned card), never writes into the outbox (a sync client watches it), and never
touches `captures/`. OFF while `seal.enabled` is false.

    seal_audit.py --config <config.yaml>      # the nightly run (systemd/tepna-seal-audit.service)
    seal_audit.py --verdict-sample            # ONE object from a synthetic sealed night, to stdout

Exit 0 whenever the audit reached a verdict, whatever it was: the log is the report, and a FAIL that
stays FAIL is no new state. Exit 2 for a usage error.
"""

from __future__ import annotations

import datetime as _dt
import hashlib
import json
import os
import stat
import sys as _sys

import seal_anchor as _anchor
import torn_tail
import verdict as _verdict

TOOL = "capture-host/seal_audit.py"
GATE = "seal-audit"
CRITERION = {"name": "seals_refused", "threshold": 0, "unit": "seals", "direction": "eq"}
AUDIT_DIR = "seal-audit"
DECIDED = ("verified", "refused")  # a seal in any other state was not judged: excluded, never a pass
# The one refusal kind of the audit itself, beside the readers' `unseal.KINDS`: a reader opens bytes and
# never sees the name of the file that holds them.
NAME_KIND = "name"


def sha256_file(path: str) -> str:
    """Streamed, constant memory. `hashlib.file_digest` owns the read loop: a hand-written sentinel loop
    turns into a loop that never ends under the mutation gate (UNDECIDED, not killed)."""
    with open(path, "rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


def seal_files(directory: str) -> list[str]:
    """The finished seals in one directory — `*.tepna` only, so a `.rev.part` re-issue in flight and the
    verdict sidecars are never read as seals. An absent directory holds none."""
    try:
        names = os.listdir(directory)
    except FileNotFoundError:
        return []
    return sorted(os.path.join(directory, n) for n in names if n.endswith(".tepna"))


UNAVAILABLE_ABSENT = "is absent"
UNAVAILABLE_EMPTY = "lists no seal"
UNAVAILABLE_UNREADABLE = "is unreadable"


def is_outbox(d: str, outbox: str) -> bool:
    """True when `d` names the outbox, however the config spells it (`outbox/`, `//`, a `.` part, a link).

    A string test alone read the outbox with a trailing slash as an archive. Each of its seals was then
    audited twice, and one with no write-time record read `unreferenced` beside its own `verified` entry."""
    return os.path.realpath(d) == os.path.realpath(outbox)


def absent_dirs(archive_dirs: list[str], outbox: str) -> dict[str, str]:
    """The configured audit directories that cannot be read as a seal store now: `{dir: why}`.

    `is absent`: the path is not a directory (a renamed path). `is unreadable`: the path is there and
    the audit cannot look at it or list it (its mode, a stale share). `lists no seal`: the directory
    exists and holds no `*.tepna`. An unmounted share leaves its empty mountpoint behind, and `isdir` passes
    it, so a test for existence alone read a lost archive as an archive with no seals (Tern HXT-30).
    A mount test cannot replace it, because an audit directory can sit below the mountpoint.

    `seal_files` reads an absent directory as no seals, which is right for the outbox of a new box. For
    an audit directory it is not: its stored seals would read as `gone` and leave the state file. The
    caller keeps their entries and the verdict names the directory instead."""
    out: dict[str, str] = {}
    for d in dict.fromkeys(archive_dirs):
        if is_outbox(d, outbox):
            continue
        # `os.stat` and not `os.path.isdir`: `isdir` answers False for each error, so a directory
        # below a parent with no search permission read `is absent`. That is a borrowed reason.
        try:
            is_dir = stat.S_ISDIR(os.stat(d).st_mode)
        except (FileNotFoundError, NotADirectoryError):
            out[d] = UNAVAILABLE_ABSENT
            continue
        except OSError:
            out[d] = UNAVAILABLE_UNREADABLE
            continue
        if not is_dir:
            out[d] = UNAVAILABLE_ABSENT
            continue
        # `seal_files` catches only an absent directory. A directory with mode 000 raised
        # `PermissionError` here, before the outbox was read: no verdict, no state and no log line,
        # and `latest.verdict.json` kept the verdict of the night before (board #23197 A1).
        try:
            found = seal_files(d)
        except OSError:
            out[d] = UNAVAILABLE_UNREADABLE
            continue
        if not found:
            out[d] = UNAVAILABLE_EMPTY
    return out


def _same_dir(seal_path: str, directory: str) -> bool:
    """Both sides normalised: a stored path keeps the configured spelling (`//`, a trailing `/`)."""
    return os.path.normpath(os.path.dirname(seal_path)) == os.path.normpath(directory)


def kept_entries(prev: dict[str, dict], absent) -> dict[str, dict]:
    """The stored entries of the seals that live in an unavailable directory, carried forward unchanged."""
    return {p: e for p, e in prev.items() if any(_same_dir(p, d) for d in absent)}


def dir_changes(prev: dict, cur: dict[str, str], kept: dict[str, int]) -> list[dict]:
    """An audit directory that went unavailable (or changed why), and one that came back.

    The seals of an unavailable directory keep their entries, so `changes` sees no move. Without this,
    a lost archive printed nothing and logged nothing: only `latest.verdict.json` said UNKNOWN."""
    out: list[dict] = []
    for d in sorted(cur):
        if prev.get(d) != cur[d]:
            out.append({"dir": d, "event": "unavailable", "why": cur[d], "kept": kept[d]})
    for d in sorted(set(prev) - set(cur)):
        out.append({"dir": d, "event": "back", "was": prev[d]})
    return out


def write_time_record(seal_path: str) -> tuple[str | None, int | None]:
    """(sha256, revision) from the write-time PASS object beside a seal; (None, None) when there is none —
    an absent record is absent, and the seal then goes through the full reader."""
    try:
        with open(seal_path + ".verdict.json", "rb") as fh:  # bytes: json.load reads UTF-8 whatever the locale
            obj = json.load(fh)
    except (OSError, ValueError):
        return None, None
    res = obj.get("result") if isinstance(obj, dict) and obj.get("status") == "PASS" else None
    if not isinstance(res, dict):
        return None, None
    sha, rev = res.get("sha256"), res.get("revision")
    return (sha if isinstance(sha, str) else None), (rev if isinstance(rev, int) else None)


def load_keys(key_dir: str) -> tuple[str, dict]:
    """(pinned fingerprint, card store), READ ONLY. Raises FileNotFoundError / ValueError when either file
    is absent or malformed — the audit never calls the `load_or_create_*` pair, which would mint a key."""
    import sealbox
    import sealfmt
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    import seal

    with open(os.path.join(key_dir, sealbox.SIGNING_NAME), "rb") as fh:
        key = serialization.load_pem_private_key(fh.read(), password=None)
    if not isinstance(key, ec.EllipticCurvePrivateKey):
        raise ValueError("the signing key is not an EC key")
    with open(os.path.join(key_dir, sealbox.CARD_STORE_NAME), "rb") as fh:
        store = json.load(fh)
    if not isinstance(store, dict) or not isinstance(store.get("keys"), dict):
        raise ValueError("the card store carries no keys")
    return sealfmt.fingerprint(seal.public_raw(key)), store


def audit_one(
    path: str,
    *,
    ref_sha: str | None,
    known_revision: int | None,
    store: dict,
    pin: str,
    referenced: bool = True,
) -> dict:
    """One seal's state: `verified` (by `hash` or by `unseal`) · `refused` with the reader's kind, or
    with `name` when the file name is not the box and night of its header ·
    `unverifiable` (its keyId is not in the store) · `unreadable` · `unknown` (the reader crashed, or
    the bytes moved under the reader) · `unreferenced` (a reader PASS with no outbox revision to hold
    the copy against: `referenced=False`)."""
    import sealbox
    import unseal

    try:
        sha = sha256_file(path)
    except OSError as e:
        return {"state": "unreadable", "kind": None, "sha256": None, "how": None, "reason": str(e)}
    # The anchor state is RE-DERIVED from the bytes beside the seal, never read back from the
    # sidecar's stored verdict: a proof adopted for an earlier revision must not read as current.
    entry = {"sha256": sha, "kind": None, "reason": None, "anchor": _anchor.read(path, sha)}
    try:
        header = unseal.read_header(path)
    except unseal.SealRefused as e:
        return {**entry, "state": "refused", "how": "unseal", "kind": e.kind, "reason": e.detail}
    except OSError as e:  # gone between the hash and the header (a sync client moving it)
        return {**entry, "state": "unreadable", "how": None, "reason": str(e)}
    # BEFORE the hash road (Tern #23726 S1). A copy of night B under the name of night A holds verified
    # bytes, and its write-time record can travel with it, so the hash agrees. The audit then said that A
    # had a good copy when no copy of A existed.
    named = f"{header.get('boxId')}-{header.get('night')}.tepna"
    if os.path.basename(path) != named:
        why = f"the file name is not {named}, the box and night in its header"
        return {**entry, "state": "refused", "how": "name", "kind": NAME_KIND, "reason": why}
    if ref_sha is not None and sha == ref_sha:
        return {**entry, "state": "verified", "how": "hash"}
    key_id = header.get("keyId")
    card_key = sealbox.card_key_for(store, key_id) if isinstance(key_id, int) else None
    if card_key is None:
        return {**entry, "state": "unverifiable", "how": None, "reason": f"keyId {key_id!r} is not in the card store"}
    v = unseal.verdict(path, card_key=card_key, pinned_fingerprint=pin, known_revision=known_revision)
    if v["status"] in ("PASS", "FAIL"):
        # The reader opened the path afresh. A verdict on bytes other than the hashed ones judges nothing.
        try:
            moved = sha256_file(path) != sha
        except OSError as e:
            return {**entry, "state": "unreadable", "how": None, "reason": str(e)}
        if moved:
            return {**entry, "state": "unknown", "how": None, "reason": "the bytes changed during the audit"}
    if v["status"] == "PASS" and not referenced:
        why = "no readable outbox record of this name holds its revision, so a stale copy cannot be told from a current one"
        return {**entry, "state": "unreferenced", "how": "unseal", "reason": why}
    if v["status"] == "PASS":
        return {**entry, "state": "verified", "how": "unseal"}
    if v["status"] == "FAIL":
        kind = (v.get("reason") or "").partition(":")[0]
        return {**entry, "state": "refused", "how": "unseal", "kind": kind, "reason": v.get("reason")}
    return {
        **entry,
        "state": "unreadable" if v["status"] == "NOT_RUN" else "unknown",
        "how": None,
        "reason": v.get("reason"),
    }


def audit(outbox: str, archive_dirs: list[str], *, key_dir: str) -> tuple[dict, str | None]:
    """({path: entry}, None) — or ({}, reason) when the keys cannot be read and nothing was examined.
    Outbox seals are held against their own write-time record; an archive copy against the outbox seal
    of the same file name (its write-time hash, and its revision as the newest one already seen)."""
    try:
        pin, store = load_keys(key_dir)
    except (OSError, ValueError) as e:
        return {}, f"the box keys under {key_dir} cannot be read ({e}) — nothing was audited"
    # An outbox that is there and cannot be listed is not an outbox with no seal: nothing was examined.
    try:
        own = seal_files(outbox)
    except OSError as e:
        return {}, f"the outbox {outbox} cannot be listed ({e}) — nothing was audited"
    states: dict[str, dict] = {}
    for p in own:
        sha, rev = write_time_record(p)
        states[p] = audit_one(p, ref_sha=sha, known_revision=rev, store=store, pin=pin)
    # An archive dir named twice, or configured as the outbox itself, is not audited twice.
    for d in [d for d in dict.fromkeys(archive_dirs) if not is_outbox(d, outbox)]:
        for p in seal_files(d):
            # The record outlives the seal: `storage.prune_seals` removes an old seal from the outbox and leaves
            # its record, so the one copy left is still held against the bytes that were verified.
            sha, rev = write_time_record(os.path.join(outbox, os.path.basename(p)))
            # REFERENCED MEANS A REVISION TO HOLD THE COPY AGAINST, not a name match. An outbox seal whose
            # write-time record is unreadable gives (None, None), and a reader PASS there cannot tell a
            # stale copy from a current one (Shrike 1080 row 2), so it reads `unreferenced`.
            states[p] = audit_one(p, ref_sha=sha, known_revision=rev, store=store, pin=pin, referenced=rev is not None)
    return states, None


def changes(prev: dict[str, dict], cur: dict[str, dict]) -> list[dict]:
    """What moved since the last run: a seal that appeared, vanished, or changed state, kind, bytes or
    anchor state. `how` is not a change — a verify by hash and a verify by reader are the same state.
    A seal that gains a third-party proof has moved, so the anchor state joins the comparison. A
    refusal that keeps its kind but names a new entry or stream has moved too, so `reason` joins it."""
    out: list[dict] = []
    for p in sorted(set(cur) - set(prev)):
        out.append({"seal": p, "event": "new", "state": cur[p]["state"], "kind": cur[p].get("kind")})
    for p in sorted(set(prev) - set(cur)):
        out.append({"seal": p, "event": "gone", "was": prev[p].get("state")})
    for p in sorted(set(prev) & set(cur)):
        a, b = prev[p], cur[p]
        was_anchor = (a.get("anchor") or {}).get("state")
        now_anchor = (b.get("anchor") or {}).get("state")
        if (a.get("state"), a.get("kind"), a.get("reason"), a.get("sha256"), was_anchor) != (
            b["state"],
            b.get("kind"),
            b.get("reason"),
            b.get("sha256"),
            now_anchor,
        ):
            out.append(
                {
                    "seal": p,
                    "event": "changed",
                    "was": a.get("state"),
                    "state": b["state"],
                    "kind": b.get("kind"),
                    "reason": b.get("reason"),
                    # An unreadable seal has no digest, so no byte comparison was made: null, never a bool.
                    "bytes_changed": (
                        None if a.get("sha256") is None or b.get("sha256") is None else a["sha256"] != b["sha256"]
                    ),
                    "anchor": now_anchor,
                }
            )
    return out


def verdict_of(
    states: dict,
    reason: str | None,
    *,
    evidence: list[str],
    commit: str | None = None,
    absent: dict[str, int] | None = None,
    why: dict[str, str] | None = None,
) -> dict:
    """PASS: every seal judged, none refused · FAIL: a seal refused · UNKNOWN: none refused but some not
    judged (named) · NOT_APPLICABLE: no seal exists yet · NOT_RUN: the keys could not be read.

    `absent` maps each unavailable audit directory to the stored seals kept for it. Those seals are
    eligible and not judged, so an unavailable directory is never a PASS and never "no seal yet".
    `why` names how each one is unavailable (`absent_dirs`); a directory it does not name `is absent`."""
    absent = absent or {}
    why = why or {}
    kept = sum(absent.values())

    def _make(status: str, pop: dict, result: dict | None, why: str | None) -> dict:
        return _verdict.make(
            gate=GATE,
            status=status,
            population=pop,
            criterion=CRITERION,
            result=result,
            evidence=evidence,
            reason=why,
            tool=TOOL,
            commit=commit,
        )

    if reason is not None:
        pop = {"checked": 0, "eligible": 0, "excluded": 0}
        return _make("NOT_RUN", pop, None, reason)
    decided = [p for p, e in states.items() if e["state"] in DECIDED]
    refused = sorted(p for p, e in states.items() if e["state"] == "refused")
    undecided = sorted(p for p, e in states.items() if e["state"] not in DECIDED)
    pop = {"checked": len(decided), "eligible": len(states) + kept, "excluded": len(undecided) + kept}
    if not states and not absent:
        return _make("NOT_APPLICABLE", pop, None, "no sealed night exists yet")
    result = {
        "seals": len(states),
        "verified_by_hash": sum(1 for e in states.values() if e["state"] == "verified" and e["how"] == "hash"),
        "verified_by_reader": sum(1 for e in states.values() if e["state"] == "verified" and e["how"] == "unseal"),
        "refused": {os.path.basename(p): states[p]["kind"] for p in refused},
        "not_judged": {os.path.basename(p): states[p]["state"] for p in undecided},
        "absent_dirs": dict(absent),
        "empty_dirs": sorted(d for d in absent if why.get(d) == UNAVAILABLE_EMPTY),
        "unreadable_dirs": sorted(d for d in absent if why.get(d) == UNAVAILABLE_UNREADABLE),
    }
    lost = [
        f"audit dir {d} {why.get(d, UNAVAILABLE_ABSENT)} ({n} stored seal(s) kept, not judged)"
        for d, n in absent.items()
    ]
    if refused:
        names = ", ".join(f"{os.path.basename(p)} ({states[p]['kind']})" for p in refused)
        return _make("FAIL", pop, result, "; ".join([f"refused: {names}", *lost]))
    if undecided or absent:
        names = ", ".join(f"{os.path.basename(p)} ({states[p]['state']})" for p in undecided)
        return _make("UNKNOWN", pop, result, "; ".join(([f"not judged: {names}"] if undecided else []) + lost))
    return _make("PASS", pop, result, None)


def _write_json_atomic(path: str, obj) -> None:
    tmp = path + ".tmp"
    with open(tmp, "wb") as fh:  # bytes: the file is UTF-8 whatever the locale
        fh.write(json.dumps(obj, indent=1, sort_keys=True).encode())
    os.replace(tmp, path)


def run(cfg: dict, *, now: _dt.datetime | None = None, commit: str | None = None) -> tuple[dict | None, list[dict]]:
    """The nightly run: (verdict, changes). (None, []) while sealing is OFF — nothing is examined or written."""
    scfg = cfg.get("seal") or {}
    if not scfg.get("enabled"):
        return None, []
    root = cfg.get("root") or "/srv/tepna"
    outbox = scfg.get("outbox") or os.path.join(root, "outbox")
    key_dir = scfg.get("key_dir") or os.path.join(root, "keys")
    archive_dirs = [d for d in (scfg.get("audit_dirs") or []) if isinstance(d, str) and d]
    out_dir = os.path.join(root, AUDIT_DIR)
    os.makedirs(out_dir, exist_ok=True)
    state_path = os.path.join(out_dir, "state.json")
    try:
        with open(state_path, "rb") as fh:
            saved = json.load(fh) or {}
    except (OSError, ValueError):
        saved = {}  # a first run, or a state file nobody can read: every seal reads as new, which is the truth
    if not isinstance(saved, dict):
        saved = {}  # valid JSON of a wrong shape is a state file nobody can read (board #19406, U24 N1)
    seals = saved.get("seals")
    # An entry that is no object holds no state to compare, so its seal reads as new too.
    prev = {p: e for p, e in seals.items() if isinstance(e, dict)} if isinstance(seals, dict) else {}
    prev_dirs = saved.get("unavailable_dirs")
    prev_dirs = prev_dirs if isinstance(prev_dirs, dict) else {}  # a state file from before this field
    # Decided ONCE, before any listing: a directory judged unavailable here is not audited below, so the
    # verdict and the listing cannot disagree about one directory.
    absent = absent_dirs(archive_dirs, outbox)
    states, reason = audit(outbox, [d for d in archive_dirs if d not in absent], key_dir=key_dir)
    at = (now or _dt.datetime.now(_dt.timezone.utc)).isoformat(timespec="seconds")
    kept = kept_entries(prev, absent)
    per_dir = {d: sum(1 for p in kept if _same_dir(p, d)) for d in absent}
    obj = verdict_of(
        states,
        reason,
        evidence=[TOOL, "capture-host/unseal.py", outbox, *archive_dirs],
        commit=commit,
        absent=per_dir,
        why=absent,
    )
    # A seal in an unavailable directory was not looked at, so it is not `gone`: it keeps its stored entry.
    moved = []
    if reason is None:
        moved = changes({p: e for p, e in prev.items() if p not in kept}, states)
        moved += dir_changes(prev_dirs, absent, per_dir)
    # THE STATE IS WRITTEN LAST (board #19406, U24-2). It was written first: when the log append then
    # raised, the state already held the new refusal, the next run found no change, and no line ever
    # named the seal. Now a run that cannot report leaves the old state, so the next run reports the
    # change again. The verdict goes first because it is the state of this run whatever else fails.
    _verdict.write(os.path.join(out_dir, "latest.verdict.json"), obj)
    if moved:
        log_path = os.path.join(out_dir, "log.jsonl")
        torn_tail.end_torn_line(log_path)
        with open(log_path, "ab") as fh:
            fh.write(
                (json.dumps({"at": at, "status": obj["status"], "changes": moved}, sort_keys=True) + "\n").encode()
            )
    if reason is None:
        _write_json_atomic(state_path, {"at": at, "seals": {**kept, **states}, "unavailable_dirs": absent})
    return obj, moved


def verdict_sample() -> dict:
    """The `seal-audit` object over a synthetic night sealed under a fresh key in a scratch directory: one
    seal, verified by its write-time hash. NOT_RUN naming the library where `cryptography` is absent (the
    JS lane's system python) — a canned PASS would be a claim about an audit nobody ran."""
    import tempfile

    try:
        import sealbox
    except ImportError as exc:
        return _verdict.make(
            gate=GATE,
            status="NOT_RUN",
            population={"checked": 0, "eligible": 0, "excluded": 0},
            criterion=CRITERION,
            result=None,
            evidence=[TOOL],
            reason=f"sealbox is not importable here ({exc}) — the sample audit did not run",
            tool=TOOL,
        )
    tmp = tempfile.TemporaryDirectory
    with tmp() as night, tmp() as key_dir, tmp() as outbox:
        with open(os.path.join(night, "Sample_X_20260101_ECG.txt"), "wb") as fh:
            fh.write(b"a;b\n1;2\n")
        key, _ = sealbox.load_or_create_signing_key(key_dir)
        store, _ = sealbox.load_or_create_card_store(key_dir)
        sealed = sealbox.seal_or_reissue(
            night,
            outbox=outbox,
            box_id="sample",
            night="2026-01-01",
            store=store,
            signing_key=key,
            cfg={"seal": {"research_consent": None}},
            version=None,
            commit=None,
        )
        if sealed["status"] != "PASS":  # no seal to audit — say why, never "no sealed night exists yet"
            return _verdict.make(
                gate=GATE,
                status="NOT_RUN",
                population={"checked": 0, "eligible": 0, "excluded": 0},
                criterion=CRITERION,
                result=None,
                evidence=[TOOL, "capture-host/sealbox.py"],
                reason=f"the sample seal did not get written ({sealed['status']}: {sealed['reason']})",
                tool=TOOL,
            )
        # The evidence names the seal it audited: the scratch directory is gone when the object is read.
        names = [os.path.basename(p) for p in seal_files(outbox)]
        return verdict_of(*audit(outbox, [], key_dir=key_dir), evidence=[TOOL, "capture-host/unseal.py", *names])


def main(argv: list[str]) -> int:
    if argv == ["--verdict-sample"]:
        print(json.dumps(verdict_sample(), indent=1))
        return 0
    if len(argv) == 2 and argv[0] == "--config":
        import yaml

        with open(argv[1], "rb") as fh:
            cfg = yaml.safe_load(fh) or {}
        obj, moved = run(cfg, commit=_verdict.commit_sha(os.path.dirname(os.path.abspath(__file__))))
        if obj is None:
            print("seal-audit: OFF — seal.enabled is false; nothing audited")
            return 0
        if obj["status"] == "NOT_RUN":
            # A RUN THAT COULD NOT READ THE KEYS EXAMINED NOTHING (Shrike 1080 row 4). It printed nothing and
            # exited 0, which a timer reads as a quiet night. It now says why and exits 2: it could not look.
            print(f"seal-audit: NOT_RUN — {obj['reason']}")
            return 2
        for c in moved:  # stdout is the journal: one line per change, and nothing on a quiet night
            print("seal-audit: " + json.dumps(c, sort_keys=True))
        if moved:
            print(f"seal-audit: {obj['status']} — {obj['reason'] or 'every seal verified'}")
        return 0
    print("usage: seal_audit.py --config <config.yaml> | --verdict-sample", file=_sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(_sys.argv[1:]))
