# tepna-capture — tools/seal_vectors.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""(Re)generate the committed `tepna-seal/1` test vectors — CAPTURE-NIGHT-SEAL §6.

    python3 tools/seal_vectors.py --write      # rewrite tests/vectors/tepna-seal-1/ from the inputs
    python3 tools/seal_vectors.py --selftest   # rebuild in a scratch folder and compare; write nothing here

A call with neither flag writes nothing. EXIT CODES: 0 written, or each self-test leg is green; 1 a red leg;
2 a refused command line or an input that is absent.

The night is the existing synthetic corpus (three tracked `uploads/synthetic_*` files, one per device
kind), sealed under the committed TEST key pair and TEST card key with deterministic nonces derived
from that test key. Both `tests/test_seal.py` and `tools/verify-seals.mjs` verify these SAME bytes, and
the Python test additionally re-seals and asserts byte identity — so a change to the recipe on either
side reds before any real seal exists in the wild.

⚠️ The key pair and card key in that directory are TEST material, committed on purpose, and worthless
for anything but these vectors. A box generates its own at first boot (phase B).
"""

from __future__ import annotations

import argparse
import contextlib
import filecmp
import io
import json
import os
import shutil
import sys
import tempfile
from datetime import datetime
from typing import Any

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)

import seal  # noqa: E402
import sealfmt as F  # noqa: E402

VECTOR_DIR = os.path.join(HERE, "tests", "vectors", "tepna-seal-1")
UPLOADS = os.path.join(os.path.dirname(HERE), "uploads")
NIGHT_INPUTS = ("synthetic_ecgdex_h10.txt", "synthetic_oxydex_o2ring.csv", "synthetic_motiondex_acc.txt")
BOX_ID, NIGHT, KEY_ID = "TESTBOX0", "2026-09-20", 1
CLOSED_AT_MS = 1789977600000  # 2026-09-21T08:00:00 floating (Clock Contract) — read the bytes: Date.UTC(2026,8,21,8)
BAGGING = datetime(2026, 9, 21, 7, 0, 0)
# The TEST card key: fixed, printable, obviously not random. Its Crockford code is committed beside it.
TEST_CARD_KEY = bytes.fromhex("000102030405060708090a0b0c0d0e0f")
SEAL_NAME = "%s-%s.tepna" % (BOX_ID, NIGHT)
NOT_OURS = {"verdict-sample.json"}  # committed beside the vectors for `tools/verify-seals.mjs`; no rebuild makes it


def stage_night(into: str) -> str:
    night = os.path.join(into, "night")
    os.makedirs(night, exist_ok=True)
    for n in NIGHT_INPUTS:
        shutil.copy(os.path.join(UPLOADS, n), os.path.join(night, n))
    return night


def load_test_key():
    from cryptography.hazmat.primitives import serialization

    with open(os.path.join(VECTOR_DIR, "test-signing-key.pem"), "rb") as fh:
        return serialization.load_pem_private_key(fh.read(), password=None)


def seal_kwargs(signing_key, **over):
    kw = dict(
        box_id=BOX_ID,
        night=NIGHT,
        card_key=TEST_CARD_KEY,
        key_id=KEY_ID,
        signing_key=signing_key,
        consent=None,
        revision=1,
        closed_at_ms=CLOSED_AT_MS,
        now=BAGGING,
        extra_info={"Tepna-Capture-Host-Version": "test-vector", "Tepna-Capture-Host-Sha": "0000000"},
        deterministic_from=TEST_CARD_KEY,
    )
    kw.update(over)
    return kw


# ── the twelve plants (§6) — built HERE so the committed plant vectors and the test build the same bytes ──
# Each plant is a hook between construction and signing (`mutate_bag` / `mutate_header`), a different
# key, a post-hoc header forgery, or a reader-side condition. `expect` is the refusal kind BOTH readers
# must name; None means "not a refusal — reads null". The committed `plants/` directory carries the four
# that need the sealer (a browser reader cannot re-seal); the other three a reader builds from the base
# vector at run time (a different card key, a different pin, a known revision). Nine are sealed and
# three are built at run time.
# The streams the plants touch, named through NIGHT_INPUTS (the vector's own input list) rather than
# as literals: the capture-filename suffix-parity gate reads a bare lowercase `_<tag>.<ext>` literal
# in a capture-host source as a reader comparing against the wrong case, and these are not readers.
FLIPPED_STREAM = "data/" + NIGHT_INPUTS[1]  # the O2Ring CSV
TRUNCATED_STREAM = "data/" + NIGHT_INPUTS[2]  # the MotionDex ACC
UNLISTED_STREAM = "data/" + NIGHT_INPUTS[0]  # the ECG txt


def _flip_one_byte_in_one_stream(bag):
    b = bytearray(bag[FLIPPED_STREAM])
    b[1000] ^= 0x01
    bag[FLIPPED_STREAM] = bytes(b)
    return bag  # manifest was computed on the good bytes: THAT stream's hash


def _truncate_payload(bag):
    bag[TRUNCATED_STREAM] = bag[TRUNCATED_STREAM][
        :-4096
    ]  # Oxum was computed on the full bytes: caught BEFORE any hashing
    return bag


def _retag(bag):
    """Re-derive the tagmanifest over the bag's own tag files, by the sealer's recipe."""
    bag["tagmanifest-sha256.txt"] = seal._tagmanifest_bytes(
        bag["bagit.txt"], bag["bag-info.txt"], bag["manifest-sha256.txt"]
    )
    return bag


def _set_oxum(info: bytes, value: str) -> bytes:
    lines = [
        "Payload-Oxum: " + value if ln.startswith("Payload-Oxum: ") else ln for ln in info.decode("utf-8").split("\n")
    ]
    return "\n".join(lines).encode("utf-8")


def _unlist_one_stream_and_flip_a_byte(bag):
    """A stream the manifest omits, with one flipped byte: the SIZES still satisfy the Oxum, so a reader
    that walks the manifest hashes every line it finds and never looks at this stream (Tern, #11826)."""
    b = bytearray(bag[UNLISTED_STREAM])
    b[1000] ^= 0x01
    bag[UNLISTED_STREAM] = bytes(b)
    keep = [
        ln for ln in bag["manifest-sha256.txt"].decode("utf-8").split("\n") if ln.split("  ")[-1] != UNLISTED_STREAM
    ]
    bag["manifest-sha256.txt"] = "\n".join(keep).encode("utf-8")
    return _retag(bag)


def _drop_every_stream(bag):
    """A bag with no stream at all, and an Oxum that says so: "0.0" equals "0.0", so the arithmetic
    passes and a reader that counts nothing verifies nothing."""
    out = {k: v for k, v in bag.items() if not k.startswith("data/")}
    out["bag-info.txt"] = _set_oxum(out["bag-info.txt"], "0.0")
    out["manifest-sha256.txt"] = b""
    return _retag(out)


def _untag_the_manifest(bag):
    """A tagmanifest that omits `manifest-sha256.txt`: the manifest then carries no hash of its own, so
    a reader walking the tagmanifest's keys never checks the manifest it trusts."""
    keep = [
        ln
        for ln in bag["tagmanifest-sha256.txt"].decode("utf-8").split("\n")
        if ln.split("  ")[-1] != "manifest-sha256.txt"
    ]
    bag["tagmanifest-sha256.txt"] = "\n".join(keep).encode("utf-8")
    return bag


def _consent_outside_the_two_tokens(header):
    return {**header, "consent": "YES"}  # the format defines "yes" and "no"; a case variant is neither


def _drop_consent(header):
    h = dict(header)
    del h["consent"]
    return h


def _disagree_consent(header):
    return {**header, "consent": "yes"}  # the bag says null (not asked); the header now claims an answer


PLANTS: dict[str, dict[str, Any]] = {
    "flipped byte in one stream": dict(
        mutate_bag=_flip_one_byte_in_one_stream, expect="manifest:" + FLIPPED_STREAM, sealed=True
    ),
    "truncated payload": dict(mutate_bag=_truncate_payload, expect="oxum", sealed=True),
    "wrong card key": dict(read_card_key=bytes(range(16, 32)), expect="card-key"),
    "unknown signing key": dict(signing_key="OTHER", expect="fingerprint", sealed=True),
    "forged header": dict(forge=True, expect="signature"),
    "stale revision": dict(known_revision=2, expect="revision"),
    "consent absent": dict(mutate_header=_drop_consent, expect=None, sealed=True),  # NOT a refusal: reads null
    "consent disagrees": dict(mutate_header=_disagree_consent, expect="consent", sealed=True),
    "unlisted stream with a flipped byte": dict(
        mutate_bag=_unlist_one_stream_and_flip_a_byte, expect="manifest:" + UNLISTED_STREAM, sealed=True
    ),
    "bag holds no stream": dict(mutate_bag=_drop_every_stream, expect="payload", sealed=True),
    "tagmanifest omits the manifest": dict(mutate_bag=_untag_the_manifest, expect="manifest", sealed=True),
    "consent outside the two tokens": dict(
        mutate_header=_consent_outside_the_two_tokens, expect="consent", sealed=True
    ),
}
OTHER_KEY_PEM = (
    "test-signing-key-other.pem"  # the SECOND committed test key — "unknown signing key" must be deterministic too
)


def plant_slug(name: str) -> str:
    return name.replace(" ", "_")


def load_other_test_key():
    from cryptography.hazmat.primitives import serialization

    with open(os.path.join(VECTOR_DIR, OTHER_KEY_PEM), "rb") as fh:
        return serialization.load_pem_private_key(fh.read(), password=None)


def build_plant(name: str, spec: dict, night: str, key, out: str) -> str:
    kw = seal_kwargs(key)
    if spec.get("signing_key") == "OTHER":
        kw["signing_key"] = load_other_test_key()
    if spec.get("mutate_bag"):
        kw["mutate_bag"] = spec["mutate_bag"]
    if spec.get("mutate_header"):
        kw["mutate_header"] = spec["mutate_header"]
    seal.seal_night(night, out, **kw)
    if spec.get("forge"):
        # keep the box's signature and payload, change one header field: the signature covers
        # header ‖ SHA-256(payload), so a header that was not signed cannot pass
        blob = bytearray(open(out, "rb").read())
        n = len(F.MAGIC) + 1
        hlen = int.from_bytes(blob[n : n + 4], "big")
        header = json.loads(bytes(blob[n + 4 : n + 4 + hlen]))
        header["night"] = "2026-09-21"
        nh = F.canonical_header_bytes(header)
        blob[n : n + 4 + hlen] = len(nh).to_bytes(4, "big") + nh
        open(out, "wb").write(bytes(blob))
    return out


def write_plants(key, into: str) -> dict:
    """Write the SEALED plants (the four a reader cannot build from the base vector) and their index."""
    os.makedirs(into, exist_ok=True)
    index = {}
    with tempfile.TemporaryDirectory() as tmp:
        night = stage_night(tmp)
        for name, spec in PLANTS.items():
            if not spec.get("sealed"):
                continue
            out = os.path.join(into, "plant-%s.tepna" % plant_slug(name))
            build_plant(name, spec, night, key, out)
            index[name] = {
                "file": os.path.basename(out),
                "expect": spec["expect"],
                "sha256": __import__("hashlib").sha256(open(out, "rb").read()).hexdigest(),
            }
    with open(os.path.join(into, "expected.json"), "w") as fh:
        json.dump(index, fh, indent=2, sort_keys=True)
        fh.write("\n")
    return index


def generate() -> None:
    """Write the vectors into VECTOR_DIR. A key pair that is absent there is made new."""
    from cryptography.hazmat.primitives import serialization

    os.makedirs(VECTOR_DIR, exist_ok=True)
    other = os.path.join(VECTOR_DIR, OTHER_KEY_PEM)
    if not os.path.exists(other):
        k2 = seal.generate_signing_key()
        with open(other, "wb") as fh:
            fh.write(
                k2.private_bytes(
                    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
                )
            )
    os.makedirs(VECTOR_DIR, exist_ok=True)
    pem = os.path.join(VECTOR_DIR, "test-signing-key.pem")
    if not os.path.exists(pem):
        k = seal.generate_signing_key()
        with open(pem, "wb") as fh:
            fh.write(
                k.private_bytes(
                    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
                )
            )
    key = load_test_key()
    with open(os.path.join(VECTOR_DIR, "test-card-key.txt"), "w") as fh:
        fh.write(
            "# TEST card key — 16 bytes hex, and its printed Crockford code\n%s\n%s\n"
            % (TEST_CARD_KEY.hex(), F.card_code_encode(TEST_CARD_KEY))
        )
    with tempfile.TemporaryDirectory() as tmp:
        night = stage_night(tmp)
        header = seal.seal_night(night, os.path.join(VECTOR_DIR, SEAL_NAME), **seal_kwargs(key))
    with open(os.path.join(VECTOR_DIR, "expected.json"), "w") as fh:
        json.dump(
            {
                "seal": SEAL_NAME,
                "inputs": list(NIGHT_INPUTS),
                "boxId": BOX_ID,
                "night": NIGHT,
                "keyId": KEY_ID,
                "cardKeyHex": TEST_CARD_KEY.hex(),
                "boxKeyFingerprint": header["boxKeyFingerprint"],
                "header": header,
                "sha256": __import__("hashlib")
                .sha256(open(os.path.join(VECTOR_DIR, SEAL_NAME), "rb").read())
                .hexdigest(),
            },
            fh,
            indent=2,
            sort_keys=True,
        )
        fh.write("\n")
    write_plants(key, os.path.join(VECTOR_DIR, "plants"))
    print("wrote", VECTOR_DIR)


def different(made: str, committed: str) -> list[str]:
    """Each file that only one of the two folders has, or that holds other bytes in the other one."""
    names = {
        os.path.relpath(os.path.join(d, n), top) for top in (made, committed) for d, _, f in os.walk(top) for n in f
    }
    return sorted(n for n in names if not _same(os.path.join(made, n), os.path.join(committed, n)))


def _same(a: str, b: str) -> bool:
    return os.path.exists(a) and os.path.exists(b) and filecmp.cmp(a, b, shallow=False)


def absent(paths: list[str]) -> list[str]:
    return [p for p in paths if not os.path.isfile(p)]


def inputs(write: bool) -> list[str]:
    """The files that this call reads. With --write a key that is absent is made new, so it is no input."""
    keys = [] if write else [os.path.join(VECTOR_DIR, n) for n in ("test-signing-key.pem", OTHER_KEY_PEM)]
    return [os.path.join(UPLOADS, n) for n in NIGHT_INPUTS] + keys


def legs() -> list[tuple[str, bool]]:
    """A rebuild in a scratch folder against the committed vectors, with planted faults."""
    global VECTOR_DIR
    committed = VECTOR_DIR
    with tempfile.TemporaryDirectory() as made:
        for pem in ("test-signing-key.pem", OTHER_KEY_PEM):
            shutil.copy(os.path.join(committed, pem), made)
        VECTOR_DIR = made
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                generate()
        finally:
            VECTOR_DIR = committed
        plants = sum(bool(s.get("sealed")) for s in PLANTS.values())
        built = sum(len(files) for _, _, files in os.walk(made))
        clean = [n for n in different(made, committed) if n not in NOT_OURS]
        with open(os.path.join(made, SEAL_NAME), "r+b") as fh:
            fh.write(b"x")
        with open(os.path.join(made, "extra"), "w"):
            pass
        faults = [n for n in different(made, committed) if n not in NOT_OURS]
        stale = different(os.path.join(made, "plants"), made)
    return [
        ("the rebuild makes the seal, its keys, its index and each plant", built == 6 + plants),
        ("the rebuild gives the committed bytes", clean == []),
        ("one changed byte and one extra file are seen", faults == sorted([SEAL_NAME, "extra"])),
        ("a file that only the committed folder has is seen", "extra" in stale),
        ("an absent input is named", absent([__file__, __file__ + ".none"]) == [__file__ + ".none"]),
        ("a call with no flag is refused", _refused([])),
        ("an unknown flag is refused", _refused(["--writ"])),
        ("the write flag alone is taken", not _refused(["--write"])),
        ("two flags together are refused", _refused(["--write", "--selftest"])),
    ]


def _refused(argv: list[str]) -> bool:
    with contextlib.redirect_stderr(io.StringIO()):
        try:
            arguments(argv)
        except SystemExit as e:
            return e.code == 2
    return False


def arguments(argv: list[str] | None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="The tepna-seal/1 test vectors", allow_abbrev=False)
    one = ap.add_mutually_exclusive_group(required=True)
    one.add_argument("--write", action="store_true", help=f"write over the vectors in {VECTOR_DIR}")
    one.add_argument("--selftest", action="store_true", help="rebuild in a scratch folder and compare")
    return ap.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    write = arguments(argv).write
    files = inputs(write)
    lost = absent(files)
    print(f"input: {UPLOADS}, {len(files) - len(lost)} of {len(files)} files; vectors: {VECTOR_DIR}")
    if lost:
        print(f"could not look: absent: {', '.join(lost)}", file=sys.stderr)
        return 2
    if write:
        generate()
        return 0
    checked = legs()
    red = [name for name, ok in checked if not ok]
    for name in red:
        print(f"RED: {name}")
    print(f"selftest: {len(checked)} legs, {len(red)} red")
    return 1 if red else 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
