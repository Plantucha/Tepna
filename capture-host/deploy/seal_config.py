# tepna-capture — deploy/seal_config.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Turn `seal.enabled` on in the box's config.yaml, and change nothing else.

CAPTURE-NIGHT-SEAL phase B: `seal.enabled: true` is the owner's switch (brief "Integration"). The
deploy script `enable-night-seal.sh` calls this module once, before its one daemon restart.

WHY A LINE EDIT AND NOT `yaml.safe_dump`. The monitor already re-emits the file with `safe_dump` on
every Settings save, so a machine-emitted config has no comments to lose. A hand-kept one does, and
a dump would silently drop them. So this module edits lines inside the `seal:` block only and then
PROVES the result: it loads the old and the new text, and the two documents must be equal apart
from the keys it set. A file that would load differently anywhere else is refused, never written.

CONSENT IS NEVER ANSWERED HERE. `research_consent` records an answer that the setup question gets
(brief §11 open item 2, the owner's wording). If the key is present, its value is left as it is. If it
is absent, this module writes the literal `null`, which means NOT ASKED. It never writes `false`
(Kestrel #10270: a `null` consent is the honest value until someone asks the question).

    python seal_config.py <config.yaml>            # write (atomic; a dated backup beside the file)
    python seal_config.py <config.yaml> --dry-run  # print what would change, write nothing

Exit 0 = written or already on · 2 = usage · 3 = refused (the file is not a block mapping we can edit
and prove, it is not UTF-8, or it is a symbolic link and a write is due) · 4 = an I/O error (the
original is untouched).

A LINK IS REFUSED, NOT FOLLOWED. `os.replace` puts a plain file in the place of the link, and the
target keeps the old text. The deploy runs as root, so it does not write where a link points either.
The refusal names the target, and the owner can give that path.
"""

from __future__ import annotations

import contextlib
import copy
import datetime
import os
import re
import shutil
import sys
import tempfile

import yaml


class SealConfigError(Exception):
    """The file cannot be edited and proven. Nothing was written."""


_TOP = re.compile(r"^seal:\s*(#.*)?$")
_KEY = re.compile(r"^(?P<ind>[ ]+)(?P<key>[A-Za-z_][A-Za-z0-9_]*):(?P<rest>.*)$")
_VALUE_COMMENT = re.compile(r"^(?P<val>[^#]*?)\s*(?P<com>#.*)?$")


def _load(text: str) -> dict:
    try:
        doc = yaml.safe_load(text)
    except yaml.YAMLError as e:
        raise SealConfigError(f"the file does not parse as YAML: {e}") from e
    if doc is None:
        doc = {}
    if not isinstance(doc, dict):
        raise SealConfigError("the file is not a YAML mapping")
    return doc


def _expected(doc: dict) -> dict:
    """The document the edit must produce: the old one, with seal.enabled true and consent defaulted
    to None only where the key was absent."""
    out = copy.deepcopy(doc)
    seal = out.get("seal")
    if seal is None:
        seal = {}
    if not isinstance(seal, dict):
        raise SealConfigError("`seal:` is not a mapping")
    seal["enabled"] = True
    seal.setdefault("research_consent", None)
    out["seal"] = seal
    return out


def enable_seal(text: str) -> tuple[str, list[str]]:
    """Return (new_text, changes). `changes` is empty when the file already has seal.enabled true and a
    research_consent key; the text then comes back byte-identical."""
    doc = _load(text)
    want = _expected(doc)
    lines = text.splitlines(keepends=True)
    starts = [i for i, ln in enumerate(lines) if _TOP.match(ln.rstrip("\r\n"))]
    if len(starts) > 1:
        raise SealConfigError("the file has more than one top-level `seal:` line")
    changes: list[str] = []

    if not starts:
        if "seal" in doc:
            raise SealConfigError("`seal` is set in a form this edit does not handle (flow style or a key alias)")
        if lines and not lines[-1].endswith("\n"):
            lines[-1] += "\n"
        lines += ["seal:\n", "  enabled: true\n", "  research_consent: null   # NOT ASKED (brief §11)\n"]
        changes += ["seal block appended", "seal.enabled → true", "seal.research_consent → null (NOT ASKED)"]
    else:
        s = starts[0]
        end = len(lines)
        for j in range(s + 1, len(lines)):
            body = lines[j].strip()
            if body and not body.startswith("#") and not lines[j].startswith((" ", "\t")):
                end = j
                break
        children = [(j, m) for j in range(s + 1, end) if (m := _KEY.match(lines[j].rstrip("\r\n")))]
        if not children:
            raise SealConfigError("`seal:` has no block-style child keys to edit")
        ind = children[0][1]["ind"]
        mine = {m["key"]: (j, m) for j, m in children if m["ind"] == ind}
        newline = "\r\n" if lines[s].endswith("\r\n") else "\n"

        # The block's last content line: trailing blank lines and comments belong to whatever follows.
        last = max(j for j in range(s + 1, end) if lines[j].strip() and not lines[j].strip().startswith("#"))

        # Insert from the bottom up, so the earlier index stays valid.
        if "research_consent" not in mine:
            lines.insert(last + 1, f"{ind}research_consent: null   # NOT ASKED (brief §11){newline}")
            changes.append("seal.research_consent (absent) → null (NOT ASKED)")

        if "enabled" in mine:
            j, m = mine["enabled"]
            vc = _VALUE_COMMENT.match(m["rest"])
            assert vc is not None  # every group is optional, so the pattern matches any string
            if doc["seal"].get("enabled") is not True:
                com = f"   {vc['com']}" if vc["com"] else ""
                lines[j] = f"{ind}enabled: true{com}{newline}"
                changes.insert(0, f"seal.enabled {vc['val'].strip()} → true")
        else:
            lines.insert(s + 1, f"{ind}enabled: true{newline}")
            changes.insert(0, "seal.enabled (absent) → true")

    new = "".join(lines)
    got = _load(new)
    if got != want:
        raise SealConfigError("the edited file does not load as the old one plus the seal keys; refusing to write")
    return new, changes


def _write_atomic(path: str, text: str, st: os.stat_result) -> None:
    d = os.path.dirname(os.path.abspath(path)) or "."
    fd, tmp = tempfile.mkstemp(prefix=".config.", suffix=".yaml.seal", dir=d)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, st.st_mode & 0o7777)
        _chown_like(tmp, st)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(tmp)
        raise


def _chown_like(path: str, st: os.stat_result) -> None:
    """The daemon reads this file as the vigil user, and the deploy runs as root. A file left owned by
    root would lock the monitor's own Settings save out of it."""
    if os.geteuid() == 0:  # pragma: no cover — only root can give a file away; proven on the box
        os.chown(path, st.st_uid, st.st_gid)


def main(argv: list[str] | None = None, _now=datetime.datetime.now) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    dry = "--dry-run" in args
    args = [a for a in args if a != "--dry-run"]
    if len(args) != 1 or args[0].startswith("-"):
        print("usage: seal_config.py <config.yaml> [--dry-run]", file=sys.stderr)
        return 2
    path = args[0]
    try:
        st = os.stat(path)
        with open(path, encoding="utf-8", newline="") as f:
            text = f.read()
    except OSError as e:
        print(f"  ✗ cannot read {path}: {e}")
        return 4
    except UnicodeDecodeError as e:
        print(
            f"  ✗ REFUSED — the file is not UTF-8: byte 0x{e.object[e.start]:02x} at offset {e.start}. {path} is untouched."
        )
        return 3
    try:
        new, changes = enable_seal(text)
    except SealConfigError as e:
        print(f"  ✗ REFUSED — {e}. {path} is untouched.")
        return 3
    consent = _load(new)["seal"]["research_consent"]
    shown = "null — NOT ASKED" if consent is None else repr(consent)
    if not changes:
        print(f"  ✓ {path}: seal.enabled is already true · research_consent: {shown} — nothing to write")
        return 0
    if os.path.islink(path):
        print(
            f"  ✗ REFUSED — {path} is a symbolic link to {os.path.realpath(path)}; give that path. Both are untouched."
        )
        return 3
    for c in changes:
        print(f"  · {c}")
    if dry:
        print(f"  — dry run: {path} is untouched")
        return 0
    backup = f"{path}.pre-seal-{_now().strftime('%Y%m%d-%H%M%S')}"
    try:
        shutil.copy2(path, backup)
        _chown_like(backup, st)
        _write_atomic(path, new, st)
    except OSError as e:
        print(f"  ✗ write failed: {e}. {path} is untouched.")
        return 4
    print(f"  ✓ wrote {path} (backup {backup}) · research_consent: {shown}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
