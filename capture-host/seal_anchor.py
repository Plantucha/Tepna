#!/usr/bin/env python3
# tepna-capture — seal_anchor.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""THE ANCHOR SIDECAR — a third-party time proof that lives BESIDE the seal, never inside it.

CAPTURE-NIGHT-SEAL §2 and `docs/NIGHT-SEAL-FORMAT.md` promised the clear header's `anchor` field would
carry "an RFC 3161 token or OpenTimestamps proof over the signature". That promise is unfillable, and the
format itself says why:

  · `anchor` is one of the canonical header keys (`sealfmt.canonical_header_bytes`), so it sits INSIDE the
    ECDSA signature and inside the AES-GCM AAD.
  · `seal()` takes `anchor` as an argument and signs the header AFTERWARDS. A proof over the signature
    therefore has to exist before the signature it covers.

One pass cannot close that circle, and patching a sealed file is forbidden (a seal is re-issued whole,
never patched). So the proof goes beside the file instead, over the thing a reader can check for itself:

  · `<seal>.ots`        — the OpenTimestamps proof, raw bytes, ABSENT until a calendar answers.
  · `<seal>.anchor.json` — `tepna.seal-anchor/1`: what was asked, what came back, what the parse found.

The digest the anchor commits to is **the sha256 of the whole sealed file** — header, signature and
ciphertext together. `sealbox.seal_or_reissue` already records that hash in `<seal>.verdict.json`, so the
anchor and the audit speak about one number.

§∅ APPLIES THROUGHOUT. A proof nobody fetched is `null` with a named `reason`, never an empty proof, never
an empty attestation list. `attestations: []` means a proof WAS parsed and carried none; `null` means no
proof was read. A claimed Bitcoin height is `bitcoin-unchecked` until two block explorers agree on the
header — this module opens no socket and makes no such claim.

The format layer is a hand-written port of `tools/pre-statement-stamp.mjs` (`parseOts`), itself written
against python-opentimestamps `core/op.py`. Same tags, same limits, same refusals, no new package.
"""

from __future__ import annotations

import datetime as _dt
import hashlib
import json
import os
import re
from typing import Any, Callable

TOOL = "capture-host/seal_anchor.py"
SCHEMA = "tepna.seal-anchor/1"

#: The fixed first 31 bytes of an OpenTimestamps proof file.
MAGIC = bytes.fromhex("004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294")
#: The attestation tags: "in a Bitcoin block" and "a calendar server holds it, no block yet".
BITCOIN_TAG = bytes.fromhex("0588960d73d71901")
PENDING_TAG = bytes.fromhex("83dfe30d2ef90c8e")
#: The operation tags of the proof format. keccak256 has no hashlib name, so a proof using it is refused.
OPS = {
    0xF0: "append",
    0xF1: "prepend",
    0xF2: "reverse",
    0xF3: "hexlify",
    0x02: "sha1",
    0x03: "ripemd160",
    0x08: "sha256",
    0x67: "keccak256",
}
#: The limits of the reference client: message and argument 4096 bytes, payload 8192, address 1000, depth 256.
LIMITS = {"msg": 4096, "payload": 8192, "uri": 1000, "depth": 256}
URI_CHARS = re.compile(r"^[A-Za-z0-9._/:-]+$")


class AnchorError(Exception):
    """A defect in a proof file. Carries the reason a reader should print."""


def _hash(name: str, msg: bytes) -> bytes:
    """One hash operation. An algorithm this OpenSSL build lacks is a refusal, never a crash."""
    try:
        h = hashlib.new(name)
    except ValueError as exc:
        raise AnchorError("operation " + name + " is absent from this build: " + str(exc)) from exc
    h.update(msg)
    return h.digest()


def parse(buf: bytes) -> dict[str, Any]:
    """Parse a whole proof. Every operation runs from the file digest, so a tag byte inside an argument is
    data and never an attestation. Raises `AnchorError` on any defect, a trailing byte included."""
    i = 0

    def take(n: int) -> bytes:
        nonlocal i
        if i + n > len(buf):
            raise AnchorError("the proof ends early, at byte " + str(len(buf)))
        out = buf[i : i + n]
        i += n
        return out

    def byte() -> int:
        return take(1)[0]

    def read_varuint(reader: Callable[[], int] = byte) -> int:
        value = 0
        shift = 0
        while True:
            if shift > 49:
                raise AnchorError("a variable-length integer is too long")
            b = reader()
            value += (b & 0x7F) << shift
            if not b & 0x80:
                return value
            shift += 7

    def varbytes(maximum: int, minimum: int = 0) -> bytes:
        n = read_varuint()
        if n > maximum or n < minimum:
            raise AnchorError("a field of " + str(n) + " bytes is outside " + str(minimum) + ".." + str(maximum))
        return take(n)

    if take(len(MAGIC)) != MAGIC:
        raise AnchorError("not an OpenTimestamps proof: the header is wrong")
    version = read_varuint()
    if version != 1:
        raise AnchorError("proof version " + str(version) + " is unknown")
    if byte() != 0x08:
        raise AnchorError("the file hash is not SHA-256")
    digest = take(32)
    attestations: list[dict[str, Any]] = []

    def attestation(tag: bytes, payload: bytes, msg: bytes) -> None:
        j = 0

        def pbyte() -> int:
            nonlocal j
            if j >= len(payload):
                raise AnchorError("an attestation payload ends early")
            out = payload[j]
            j += 1
            return out

        found: dict[str, Any]
        if tag == BITCOIN_TAG:
            height = read_varuint(pbyte)
            # The reference client holds the message against the block's merkle root, so it must be 32 bytes.
            if len(msg) == 32:
                found = {"kind": "bitcoin", "height": height, "commitment": msg.hex()}
            else:
                found = {
                    "kind": "bitcoin",
                    "height": height,
                    "commitment": None,
                    "defect": "the attested message is " + str(len(msg)) + " bytes, not 32",
                }
        elif tag == PENDING_TAG:
            n = read_varuint(pbyte)
            if n > LIMITS["uri"] or j + n > len(payload):
                raise AnchorError("a calendar address of " + str(n) + " bytes")
            uri = payload[j : j + n].decode("latin-1")
            j += n
            if not URI_CHARS.match(uri):
                raise AnchorError("a calendar address with a character outside the allowed set")
            found = {"kind": "pending", "uri": uri}
        else:
            attestations.append({"kind": "unknown", "tag": tag.hex()})
            return
        if j != len(payload):
            raise AnchorError("an attestation payload has bytes after its value")
        attestations.append(found)

    def walk(msg: bytes, depth: int) -> None:
        if depth > LIMITS["depth"]:
            raise AnchorError("the proof tree is deeper than " + str(LIMITS["depth"]))

        def item(tag: int) -> None:
            if tag == 0x00:
                attestation(take(8), varbytes(LIMITS["payload"]), msg)
                return
            op = OPS.get(tag)
            if op is None:
                raise AnchorError("operation 0x" + format(tag, "02x") + " is unknown")
            if op == "keccak256":
                raise AnchorError("operation keccak256 has no hash here")
            # No check on `len(msg)` here, and none is reachable: the first message is the 32-byte file
            # digest, and every later one is an `out` that already passed the result bound below. The JS
            # parser carries the check defensively; a branch no input can take is dead code here.
            if op in ("append", "prepend"):
                arg = varbytes(LIMITS["msg"], 1)
                out = msg + arg if op == "append" else arg + msg
            elif op == "reverse":
                out = msg[::-1]
            elif op == "hexlify":
                out = msg.hex().encode("latin-1")
            else:
                out = _hash(op, msg)
            if len(out) > LIMITS["msg"]:
                raise AnchorError("an operation result of " + str(len(out)) + " bytes")
            walk(out, depth + 1)

        tag = byte()
        while tag == 0xFF:
            item(byte())
            tag = byte()
        item(tag)

    walk(digest, 0)
    if i != len(buf):
        raise AnchorError(str(len(buf) - i) + " byte(s) after the end of the proof")
    return {"digest": digest.hex(), "attestations": attestations}


def verify(proof: bytes, seal_sha: str) -> dict[str, Any]:
    """Does this proof prove THIS seal, and how far has it got? Never raises.

    `state` is one of `bitcoin-unchecked` · `pending` · `no-attestation` · `wrong-digest` · `unreadable`.
    Each path of a parsed proof ends in an attestation, so `no-attestation` means none of a KNOWN kind: the
    reason counts the others.
    A height is UNCHECKED on purpose: confirming it costs two block explorers, and this module opens no
    socket. A reader that prints a time from an unchecked height has fabricated it.
    """
    try:
        parsed = parse(proof)
    except AnchorError as exc:
        return {
            "readable": False,
            "proves": False,
            "state": "unreadable",
            "reason": str(exc),
            "attestations": None,
            "pending": None,
            "bitcoin": None,
        }
    if parsed["digest"] != seal_sha:
        return {
            "readable": True,
            "proves": False,
            "state": "wrong-digest",
            "reason": "the proof commits to " + parsed["digest"][:16] + "…, not to this seal",
            "attestations": parsed["attestations"],
            "pending": None,
            "bitcoin": None,
        }
    pending = [a["uri"] for a in parsed["attestations"] if a["kind"] == "pending"]
    bitcoin = [
        {"height": a["height"], "commitment": a["commitment"]} for a in parsed["attestations"] if a["kind"] == "bitcoin"
    ]
    if bitcoin:
        state, reason = "bitcoin-unchecked", "a block height is claimed; no explorer confirmed it here"
    elif pending:
        state, reason = "pending", "a calendar holds the digest; no block yet"
    else:
        state = "no-attestation"
        reason = (
            "the proof carries "
            + str(len(parsed["attestations"]))
            + " attestation(s), and none is of a kind this parser knows"
        )
    return {
        "readable": True,
        "proves": True,
        "state": state,
        "reason": reason,
        "attestations": parsed["attestations"],
        "pending": pending,
        "bitcoin": bitcoin,
    }


def proof_path(seal_path: str) -> str:
    """Where the raw proof bytes live."""
    return seal_path + ".ots"


def sidecar_path(seal_path: str) -> str:
    """Where the record lives."""
    return seal_path + ".anchor.json"


def _write_json_atomic(path: str, obj: Any) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, indent=2, sort_keys=True)
        fh.write("\n")
    os.replace(tmp, path)


def record(
    seal_path: str, seal_sha: str, *, proof: bytes | None, reason: str | None, now: _dt.datetime | None = None
) -> dict[str, Any]:
    """The sidecar object for one seal. Pure: it writes nothing."""
    stamp = (now or _dt.datetime.now(_dt.UTC)).strftime("%Y-%m-%dT%H:%M:%SZ")
    out: dict[str, Any] = {
        "schema": SCHEMA,
        "tool": TOOL,
        "writtenAt": stamp,
        "seal": os.path.basename(seal_path),
        "sealSha256": seal_sha,
        "digestAlgorithm": "sha256",
    }
    if proof is None:
        if reason is None:
            raise AnchorError("an absent proof needs a named reason")
        out.update(
            {"proof": None, "reason": reason, "state": None, "attestations": None, "pending": None, "bitcoin": None}
        )
        return out
    checked = verify(proof, seal_sha)
    out.update(
        {
            "proof": proof_path(os.path.basename(seal_path)),
            "proofSha256": hashlib.sha256(proof).hexdigest(),
            "reason": checked["reason"],
            "state": checked["state"],
            "attestations": checked["attestations"],
            "pending": checked["pending"],
            "bitcoin": checked["bitcoin"],
        }
    )
    return out


def write(
    seal_path: str, seal_sha: str, *, proof: bytes | None, reason: str | None, now: _dt.datetime | None = None
) -> str:
    """Write the sidecar, and the proof bytes when there are any. Returns the sidecar path."""
    obj = record(seal_path, seal_sha, proof=proof, reason=reason, now=now)
    if proof is not None:
        tmp = proof_path(seal_path) + ".tmp"
        with open(tmp, "wb") as fh:
            fh.write(proof)
        os.replace(tmp, proof_path(seal_path))
    else:
        # A proof adopted for the revision these bytes replace proves nothing about THESE bytes, so it
        # does not stay beside them. Leaving it would hand the next reader a proof of the wrong file.
        try:
            os.unlink(proof_path(seal_path))
        except FileNotFoundError:
            pass  # no proof was ever adopted for this seal, which is the ordinary case
    path = sidecar_path(seal_path)
    _write_json_atomic(path, obj)
    return path


def read(seal_path: str, seal_sha: str) -> dict[str, Any] | None:
    """The anchor state of one seal, re-derived from the bytes on disk. `None` when no sidecar exists.

    The audit never trusts the stored `state`: it re-parses `<seal>.ots` against the sha256 it measured
    this run. A sidecar whose named proof file has vanished reads `unreadable` with that as its reason.
    """
    path = sidecar_path(seal_path)
    try:
        with open(path, "rb") as fh:
            stored = json.load(fh)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        return {
            "state": "unreadable",
            "reason": "the sidecar does not parse: " + str(exc),
            "proves": False,
            "attestations": None,
            "pending": None,
            "bitcoin": None,
        }
    if not isinstance(stored, dict) or stored.get("proof") is None:
        reason = stored.get("reason") if isinstance(stored, dict) else "the sidecar is not an object"
        return {
            "state": None,
            "reason": reason,
            "proves": False,
            "attestations": None,
            "pending": None,
            "bitcoin": None,
        }
    try:
        with open(proof_path(seal_path), "rb") as fh:
            proof = fh.read()
    except OSError as exc:
        return {
            "state": "unreadable",
            "reason": "the named proof file does not open: " + str(exc),
            "proves": False,
            "attestations": None,
            "pending": None,
            "bitcoin": None,
        }
    out = verify(proof, seal_sha)
    out.pop("readable", None)
    return out


def _sha256_file(path: str) -> str:
    """The seal's own digest, streamed at constant memory. `hashlib.file_digest` owns the read loop,
    because a hand-written sentinel loop becomes a loop that never ends under the mutation gate: two
    mutants of the sentinel form this call replaced read UNDECIDED, which is unmeasured and not killed (measured on this
    file, 2026-12-10). `seal_audit.sha256_file` carries the same note and the same call; neither module
    imports the other, because the audit imports THIS one and a cycle would break both."""
    with open(path, "rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


def main(argv: list[str]) -> int:
    """Adopt a proof fetched on another machine, or print what the sidecar already holds.

        seal_anchor.py --seal <path.tepna> --proof <path.ots>   # verify against the seal, write the sidecar
        seal_anchor.py --seal <path.tepna>                      # print the state, write nothing

    Exit 0 when a state was reached, 1 when a proof does not prove this seal, 2 for a usage error.
    """
    seal = None
    proof = None
    rest = list(argv)
    while rest:
        flag = rest.pop(0)
        if flag in ("--seal", "--proof") and rest:
            value = rest.pop(0)
            if flag == "--seal":
                seal = value
            else:
                proof = value
            continue
        print("usage: seal_anchor.py --seal <path.tepna> [--proof <path.ots>]")
        return 2
    if seal is None:
        print("usage: seal_anchor.py --seal <path.tepna> [--proof <path.ots>]")
        return 2
    if not os.path.exists(seal):
        print("no such seal: " + seal)
        return 2
    seal_sha = _sha256_file(seal)
    if proof is None:
        state = read(seal, seal_sha)
        if state is None:
            print("no anchor sidecar beside " + os.path.basename(seal))
            return 0
        print(json.dumps(state, indent=2, sort_keys=True))
        return 0
    try:
        with open(proof, "rb") as fh:
            blob = fh.read()
    except OSError as exc:
        print("the proof does not open: " + str(exc))
        return 2
    checked = verify(blob, seal_sha)
    if not checked["proves"]:
        print("refused (" + checked["state"] + "): " + checked["reason"])
        return 1
    path = write(seal, seal_sha, proof=blob, reason=None)
    print(checked["state"] + ": " + checked["reason"])
    print("wrote " + path)
    return 0


if __name__ == "__main__":  # pragma: no cover - the CLI is exercised through main()
    import sys

    raise SystemExit(main(sys.argv[1:]))
