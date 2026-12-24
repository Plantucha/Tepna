#!/usr/bin/env python3
# tepna-capture — polar_mirror.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# MIRROR THE DEVICE'S FILESYSTEM TO DISK ONCE, THEN ANALYSE LOCALLY FOREVER.
#
# Written after spending most of a day doing exploratory round trips over a BLE link that fails every
# few minutes — listing a directory, thinking, listing another, losing the session, starting again.
# That is the wrong shape. The link is the scarce, unreliable resource; the analysis is free. So take
# everything in one pass, and never pay for a question twice.
#
# ── TWO THINGS THAT COST A DAY, BOTH FIXED HERE ─────────────────────────────────────────────────────
#
# * `Trusted: no` BREAKS PS-FTP, and the error does not say so. `PolarPsFtp.__aenter__` fails at
#   `start_notify(MTU_CHAR)` with GATT `UNLIKELY_ERROR (0x0E)` — the same code an un-bonded read gives
#   (POLAR-OFFLINE-DOWNLOAD: "Bonding is mandatory"). But `bluetoothctl info` showed **Paired: yes,
#   Bonded: yes** and it still failed; the missing property was TRUST. One `bluetoothctl trust <addr>`
#   and every listing worked immediately. Bonded-but-untrusted is indistinguishable from unbonded at
#   the ATT layer, so this is checked and repaired before anything else is attempted.
# * THE CAPTURE DAEMON HOLDS THE SINGLE LINK. See `link_guard.require_free_link()`.
#
# ── WHAT IT DOES ────────────────────────────────────────────────────────────────────────────────────
#
# Walks from `/`, GETs every file, writes them under a local root mirroring the device paths, and emits
# a manifest with sizes and hashes. RESUMABLE: a file already present with the expected size is skipped,
# so a link that dies half way costs only the remainder. Per-file timeouts, because some paths hang
# rather than erroring and one of them must not consume the window.
#
# ⚠️ PRIVACY. `/U/0/USERID.BPB` contains the owner's REAL NAME and Polar account UUID — measured
# 2026-08-03. A mirror of this device is personal data. It is written to the gitignored capture root by
# default, `--redact` blanks the known PII files (and refuses a folder where an earlier run left one of them
# in full), and nothing here should ever be committed. The export
# pipeline scrubs serials with `dexScrubExport`; device files have no such pipeline, so the care has to
# be here.
#
#   python polar_mirror.py --address AA:BB:CC:DD:E0:15 --out /srv/tepna/captures/device-mirror
#   python polar_mirror.py --address … --out … --redact          # blank the PII files

from __future__ import annotations

import argparse
import asyncio
import datetime as _dt
import hashlib
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from link_guard import require_free_link  # noqa: E402

import polar_psftp as psftp  # noqa: E402

# Files known to carry personal data or SECRETS. `--redact` writes a placeholder instead of the bytes.
#
# `/SYS/BT/<n>/BTDEV.BPB` is the BONDING TABLE — one directory per paired host, each carrying the peer's
# address and a 128-bit key (LTK/IRK). Measured 2026-08-03: slot 0 held another host's MAC and key, slot
# 1 held vigil's. So anything that can reach PS-FTP can read the pairing secrets for EVERY host the
# device is bonded to, not just its own. That is a stronger reason to redact than the name in USERID.
PII = {"/U/0/USERID.BPB"}
PII_PREFIXES = ("/SYS/BT/",)
PLACEHOLDER = "REDACTED — personal data or bonding key material\n"
# Paths observed to hang rather than error over BLE; still attempted, but they must not eat the window.
FILE_TIMEOUT = 45.0
LIST_TIMEOUT = 40.0


class UnredactedMirror(Exception):
    """The folder of a `--redact` run already holds personal files in full. The argument is their paths."""


def _is_pii(path: str) -> bool:
    return path in PII or path.startswith(PII_PREFIXES)


def unredacted_files(root: str) -> list[str]:
    """The personal files under `root` that hold more than the placeholder, as paths of the device.

    A file that cannot be read counts, because nobody can say that it is blank."""
    found = []
    for dirpath, _dirs, names in os.walk(root):
        for name in names:
            local = os.path.join(dirpath, name)
            path = "/" + os.path.relpath(local, root).replace(os.sep, "/")
            if not _is_pii(path):
                continue
            try:
                with open(local, "rb") as fh:
                    if fh.read() == PLACEHOLDER.encode("utf-8"):
                        continue
            except OSError:
                pass  # it counts: see above
            found.append(path)
    return sorted(found)


def _leaves_the_folder(path: str) -> bool:
    """A name of the DEVICE decides where this tool writes, so a path with a `..` is refused, not followed."""
    return ".." in path.split("/")


def ensure_trusted(address: str) -> str:
    """Bonded is not enough — PS-FTP needs TRUSTED, and says `UNLIKELY_ERROR` when it is missing."""
    try:
        info = subprocess.run(["bluetoothctl", "info", address], capture_output=True, text=True, timeout=20).stdout
        if "Trusted: yes" in info:
            return "already trusted"
        subprocess.run(["bluetoothctl", "trust", address], capture_output=True, text=True, timeout=20)
        return "trust set (was untrusted — this is what makes PS-FTP return UNLIKELY_ERROR)"
    except Exception as exc:  # noqa: BLE001
        return f"could not check/set trust: {type(exc).__name__}"


async def walk(fs, path, out, depth=0, max_depth=6):
    if depth > max_depth:
        # Not entered is not enumerated: record it beside a failed or cut listing, so `unlisted` and
        # the INCOMPLETE warning count this subtree as missing instead of reading as a complete mirror.
        out["errors"][path] = (
            f"list: depth limit {max_depth} reached — not enumerated; anything below this path is "
            "MISSING from this mirror"
        )
        return
    try:
        entries, truncated = await asyncio.wait_for(fs.list_dir_ex(path), LIST_TIMEOUT)
    except Exception as exc:  # noqa: BLE001
        out["errors"][path] = f"list: {type(exc).__name__}: {exc}"
        return
    out["dirs"][path] = [{"name": n, "size": s} for n, s in entries]
    if truncated:
        # A MIRROR THAT SILENTLY OMITS FILES IS WORSE THAN NO MIRROR — the manifest is what later
        # analysis trusts to say what was on the device. A cut listing is therefore recorded as an
        # ERROR even though the pull of what DID arrive proceeds normally (psftp.TruncatedProtobuf).
        out["errors"][path] = (
            f"list: TRUNCATED — the reply was cut off after {len(entries)} "
            "complete entries; anything below this path is MISSING from this "
            "mirror. Re-run to pick it up."
        )
    for name, _size in entries:
        if name.endswith("/"):
            await walk(fs, path + name, out, depth + 1, max_depth)


async def fetch_all(fs, out, root, redact):
    files = [(p + e["name"], e["size"]) for p, es in out["dirs"].items() for e in es if not e["name"].endswith("/")]
    out["n_files_seen"] = len(files)
    for path, size in files:
        if _leaves_the_folder(path):
            out["files"][path] = {"declared": size, "status": "REFUSED — the path goes outside the mirror folder"}
            continue
        dest = os.path.join(root, path.lstrip("/"))
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        if redact and _is_pii(path):  # before the size question: a personal file is never "already local"
            with open(dest, "w", encoding="utf-8") as fh:
                fh.write(PLACEHOLDER)
            out["files"][path] = {"bytes": size, "status": "REDACTED (personal data / bonding keys)"}
            continue
        if os.path.exists(dest) and os.path.getsize(dest) == size and size:
            out["files"][path] = {"bytes": size, "status": "already local"}
            continue
        try:
            raw = await asyncio.wait_for(fs.get(path, timeout=FILE_TIMEOUT), FILE_TIMEOUT + 10)
            with open(dest, "wb") as fh:
                fh.write(raw)
            out["files"][path] = {
                "bytes": len(raw),
                "declared": size,
                "sha256_12": hashlib.sha256(raw).hexdigest()[:12],
                # A SHORT FILE IS NO PULLED FILE. Its bytes stay on disk and the next run takes it again. A
                # longer one is whole: the device wrote on it after the listing.
                "status": f"SHORT — {len(raw)} of {size} bytes"
                if len(raw) < size
                else ("pulled" if len(raw) == size else "pulled (size differs)"),
            }
        except TimeoutError:
            out["files"][path] = {"declared": size, "status": "TIMEOUT — device never answered"}
        except Exception as exc:  # noqa: BLE001
            out["files"][path] = {"declared": size, "status": f"{type(exc).__name__}: {exc}"}
        with open(os.path.join(root, "MANIFEST.json"), "w") as fh:
            json.dump(out, fh, indent=1, default=str)


async def mirror(address, out_root, redact) -> dict:
    # BEFORE ANY CONTACT, and it changes nothing. To blank the file here would destroy what can be the only
    # copy of it, so the person takes a new folder.
    if redact and (full := unredacted_files(out_root)):
        raise UnredactedMirror(full)
    out = {
        "address": address,
        "started": _dt.datetime.now().isoformat(),
        "trust": ensure_trusted(address),
        "dirs": {},
        "files": {},
        "errors": {},
    }
    os.makedirs(out_root, exist_ok=True)
    async with psftp.PolarPsFtp(address) as fs:
        await walk(fs, "/", out)
        await fetch_all(fs, out, out_root, redact)
    out["finished"] = _dt.datetime.now().isoformat()
    with open(os.path.join(out_root, "MANIFEST.json"), "w") as fh:
        json.dump(out, fh, indent=1, default=str)
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Mirror a Polar device's PS-FTP filesystem to disk")
    ap.add_argument("--address", required=True)
    ap.add_argument("--out", required=True, help="local root (use a gitignored path — this is personal data)")
    ap.add_argument("--redact", action="store_true", help="blank files known to carry personal data")
    a = ap.parse_args(argv)
    require_free_link()
    try:
        res = asyncio.run(mirror(a.address, a.out, a.redact))
    except UnredactedMirror as exc:
        print(
            f"REFUSED — {a.out} holds personal files of an earlier run in full:\n"
            + "".join(f"  {p}\n" for p in exc.args[0])
            + "Nothing was read from the device and nothing was changed. Use --redact with a new folder.",
            file=sys.stderr,
        )
        return 2
    # `v["status"]`, never `.get("status", "")`: `walk` sets a status on EVERY entry it records (five
    # arms, five statuses), so the default stood for a state that cannot arise, and a default standing
    # in for absence is the §∅ bug. The `failed` filter below reads the key directly too.
    pulled = sum(1 for v in res["files"].values() if str(v["status"]).startswith("pulled"))
    failed = {
        k: v["status"]
        for k, v in res["files"].items()
        if not str(v["status"]).startswith(("pulled", "already", "REDACTED"))
    }
    print(
        json.dumps(
            {
                "dirs": len(res["dirs"]),
                "files_seen": res.get("n_files_seen"),
                "pulled": pulled,
                "trust": res["trust"],
                # §∅: THE NUMBERS ABOVE ARE OVER WHAT WAS ENUMERATED. `walk` records a directory that
                # would not list, and one whose listing came back cut, in `errors` — and `failed` below
                # reads PER-FILE statuses, so a file under an unread directory has no entry there at
                # all. Without this count a run that listed five of nine directories printed exactly
                # like a complete one, and the decision it feeds is whether to wipe the device.
                # MANIFEST.json always carried `errors`; the summary a person reads did not.
                "unlisted": len(res["errors"]),
                "unlisted_dirs": res["errors"],
                "failed": failed,
                "manifest": os.path.join(a.out, "MANIFEST.json"),
            },
            indent=2,
        )
    )
    if res["errors"]:
        print(
            f"\nINCOMPLETE — {len(res['errors'])} director(y/ies) would not list, or listed short, so "
            "this mirror\nmay omit files the device holds. Every count above is over what this run "
            "enumerated.\nDo not wipe the device on this run."
        )
    if failed:
        print(
            f"INCOMPLETE — {len(failed)} file(s) did not arrive whole. `failed` above names each one.\n"
            "Do not wipe the device on this run.",
            file=sys.stderr,
        )
    return 1 if failed or res["errors"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
