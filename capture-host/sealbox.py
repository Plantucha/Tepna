# tepna-capture — sealbox.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""THE BOX SIDE OF THE NIGHT SEAL — CAPTURE-NIGHT-SEAL phase B, decisions §13.

`seal.py` seals a directory when handed every input; this module is where those inputs LIVE on the box
and when a night gets sealed:

  · the per-box P-256 signing key — `<keys>/seal-signing.pem`, 0600, generated once by the daemon the
    first time a seal is needed, never written anywhere else (§13 (1));
  · the card key store — `<keys>/seal-card.json`, 0600: the CURRENT `keyId` and every key ever issued,
    because a lost card is re-displayed from the plaintext the box holds and an old night is re-issued
    under the key it was sealed with (§13 (2));
  · the card — `<root>/card/<boxId>-card-k<keyId>.html`, self-contained, printed by the browser; the QR
    only when `segno` is importable, and the card SAYS when it is not (§13 (2));
  · `extra_info` for bag-info — version, commit, device inventory (names and ids, never addresses),
    consent (null until asked), revision (§13 (3));
  · `seal_or_reissue()` — the decision per settled night: no seal ⇒ revision 1; a seal whose header's
    files/bytes no longer match the directory (a post-close writer) ⇒ revision+1 written to a temp
    name, VERIFIED with `unseal.unseal`, then swapped in; every outcome a `tepna.verdict/1` object
    (`gate: night-seal`) beside the seal.

Nothing here talks to a network, listens on a port, or touches a file under `captures/` — the
unsealed night stays as the evidence record; `outbox/` receives copies.
"""

from __future__ import annotations

import contextlib
import datetime as _dt
import hashlib
import hmac
import html
import importlib
import json
import logging
import os
import re
from typing import Any
import socket

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

import nightarchive as _nightarchive
import seal as _seal
import seal_anchor as _anchor
import sealfmt as F
import unseal as _unseal
import verdict as _verdict

log = logging.getLogger("tepna.sealbox")

SIGNING_NAME = "seal-signing.pem"
CARD_STORE_NAME = "seal-card.json"
# THE FIRST RUN'S OPEN PROMISE. Written before the first card store, removed once the signing key
# exists. A store with no key and no marker is a lost key, never a first run (Shrike 1080 M2).
PENDING_NAME = "seal-signing.pending"
_CARD_RE = re.compile(r"-card-k\d+\.html$")
TOOL = "capture-host/sealbox.py"
GATE = "night-seal"
CRITERION = {"name": "seal_verifies_after_write", "threshold": 0, "unit": "refusals", "direction": "eq"}


class SealBoxError(Exception):
    """A box-side precondition the seal cannot proceed without (key unreadable, store malformed)."""


# ── (1) the signing key ───────────────────────────────────────────────────────────────────────────────


def _write_private_0600(path: str, data: bytes) -> None:
    # A writer that was killed leaves its `.tmp`, and O_EXCL then refused each later write of this file.
    with contextlib.suppress(FileNotFoundError):
        os.unlink(path + ".tmp")
    fd = os.open(path + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(path + ".tmp", path)
    finally:
        if os.path.exists(path + ".tmp"):
            os.unlink(path + ".tmp")


def load_or_create_signing_key(key_dir: str) -> tuple[ec.EllipticCurvePrivateKey, bool]:
    """(key, created). Generated ONCE when absent; an unreadable or malformed existing file raises —
    never silently replaced, because a new key breaks the fingerprint every reader has pinned."""
    path = os.path.join(key_dir, SIGNING_NAME)
    pending = os.path.join(key_dir, PENDING_NAME)
    if os.path.exists(path):
        try:
            with open(path, "rb") as fh:
                key = serialization.load_pem_private_key(fh.read(), password=None)
        except (OSError, ValueError, TypeError) as e:
            raise SealBoxError(f"signing key {path} unreadable: {e!r} — regeneration is an operator action") from e
        if not isinstance(key, ec.EllipticCurvePrivateKey):
            raise SealBoxError(f"signing key {path} is not an EC key")
        if os.path.exists(pending):  # a crash after the key write left the promise behind; it is kept
            os.unlink(pending)
        return key, False
    os.makedirs(key_dir, mode=0o700, exist_ok=True)
    # The FIRST RUN mints the card store before the key (Shrike report 844 F2). Once a signing key
    # exists, an absent store is a loss and `load_or_create_card_store` refuses it. A crash between the
    # two writes then leaves a store, the pending marker and no key, which the next call completes.
    if not os.path.exists(os.path.join(key_dir, CARD_STORE_NAME)):
        load_or_create_card_store(key_dir)
    # ∅ AN ABSENT KEY BESIDE A STORE WITH NO PENDING MARKER IS A LOSS, NOT A FIRST RUN (Shrike 1080
    # M2). Minting here broke the fingerprint every reader had pinned, and the next seal still read PASS.
    elif not os.path.exists(pending):
        raise SealBoxError(
            f"signing key {path} is absent beside an existing card store — a lost key is an operator "
            "action, never a fresh signing key"
        )
    key = _seal.generate_signing_key()
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    _write_private_0600(path, pem)
    os.unlink(pending)
    log.info("seal: generated the box signing key at %s (fingerprint %s)", path, F.fingerprint(_seal.public_raw(key)))
    return key, True


# ── (2) the card key store ────────────────────────────────────────────────────────────────────────────


def _utc_now_iso() -> str:
    return _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def load_or_create_card_store(key_dir: str, rng=os.urandom) -> tuple[dict, bool]:
    """(store, created). `{"keyId": N, "keys": {"1": hex, ...}, "createdAt", "rotatedAt": [...]}`."""
    path = os.path.join(key_dir, CARD_STORE_NAME)
    if os.path.exists(path):
        try:
            # Bytes in, so the codec is the JSON one (UTF-8), never the locale default.
            with open(path, "rb") as fh:
                store = json.load(fh)
            kid = int(store["keyId"])
            key = bytes.fromhex(store["keys"][str(kid)])
        except (OSError, ValueError, KeyError, TypeError) as e:
            raise SealBoxError(f"card store {path} unreadable or malformed: {e!r}") from e
        if len(key) != F.CARD_KEY_BYTES:
            raise SealBoxError(f"card store {path}: key {kid} is not {F.CARD_KEY_BYTES} bytes")
        return store, False
    # ∅ AN ABSENT STORE BESIDE A SIGNING KEY IS A LOSS, NOT A FIRST RUN (Shrike report 844 F2). Minting
    # keyId 1 here gave the box a new card key and the next seal still read PASS, while every old
    # night's key was gone. The first run mints the store before the key, so this case never arises.
    if os.path.exists(os.path.join(key_dir, SIGNING_NAME)):
        raise SealBoxError(
            f"card store {path} is absent beside an existing signing key — a lost store is an operator "
            "action, never a fresh card key"
        )
    os.makedirs(key_dir, mode=0o700, exist_ok=True)
    # A first store owes a signing key, so the promise goes down before the store does. A marker that a
    # crash left behind is replaced in place: the write is a rename.
    _write_private_0600(os.path.join(key_dir, PENDING_NAME), b"")
    store = {"keyId": 1, "keys": {"1": rng(F.CARD_KEY_BYTES).hex()}, "createdAt": _utc_now_iso(), "rotatedAt": []}
    _write_private_0600(path, json.dumps(store, indent=1).encode())
    log.info("seal: generated card key 1 at %s", path)
    return store, True


def current_card_key(store: dict) -> tuple[int, bytes]:
    kid = int(store["keyId"])
    return kid, bytes.fromhex(store["keys"][str(kid)])


def card_key_for(store: dict, key_id: int) -> bytes | None:
    """The key a given night was sealed with — kept so a re-issue stays under the night's own keyId."""
    hexkey = (store.get("keys") or {}).get(str(int(key_id)))
    return bytes.fromhex(hexkey) if isinstance(hexkey, str) else None


def rotate_card(key_dir: str, store: dict, rng=os.urandom) -> dict:
    """STOLEN card: mint keyId+1. Old keys stay (old nights stay readable and re-issuable under them)."""
    kid = int(store["keyId"]) + 1
    store = {
        **store,
        "keyId": kid,
        "keys": {**store["keys"], str(kid): rng(F.CARD_KEY_BYTES).hex()},
        "rotatedAt": list(store.get("rotatedAt") or []) + [_utc_now_iso()],
    }
    # The write goes to a temp name and `os.replace` swaps it in, so a failed write keeps the old store.
    # An unlink before the write left no store at all on an OSError (Shrike report 844 F2).
    path = os.path.join(key_dir, CARD_STORE_NAME)
    _write_private_0600(path, json.dumps(store, indent=1).encode())
    log.warning("seal: card ROTATED to keyId %d — nights sealed from now on need the new card", kid)
    return store


# ── the card ──────────────────────────────────────────────────────────────────────────────────────────


def _load_segno(import_module=importlib.import_module):
    """The QR encoder, or None when it is not installed — a dependency the owner adds to the box (§13 (2))."""
    try:
        return import_module("segno")
    except ImportError:
        return None


def qr_svg(text: str, encoder=None) -> str | None:
    """The QR as inline SVG when `segno` is importable (or an `encoder` with segno's `make` is handed
    in); None — and the card says so — when it is not."""
    segno = encoder if encoder is not None else _load_segno()
    if segno is None:
        return None
    import io

    buf = io.BytesIO()
    segno.make(text, error="m").save(buf, kind="svg", scale=6, border=2, xmldecl=False, svgns=True)
    return buf.getvalue().decode("utf-8")


def render_card_html(*, box_id: str, key_id: int, card_key: bytes, fingerprint: str, qr: str | None) -> str:
    """One self-contained page: no script, no external fetch, prints on one sheet. The code is what the
    Dex asks for; the fingerprint is what pins the box; the QR is a convenience for the same code."""
    code = F.card_code_encode(card_key)
    e = html.escape
    qr_block = (
        qr
        if qr
        else '<p class="noqr">No QR on this card: the box has no QR encoder installed '
        "(<code>segno</code>). Type the code — it works in every browser.</p>"
    )
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Tepna card · box {e(box_id)} · key {key_id}</title>
<style>
body{{font:16px/1.4 system-ui,sans-serif;margin:2rem;color:#111;background:#fff}}
.card{{max-width:640px;border:2px solid #111;border-radius:12px;padding:1.5rem}}
h1{{font-size:1.25rem;margin:0 0 .25rem}} .sub{{color:#555;margin:0 0 1rem}}
.code{{font:700 2rem/1.2 ui-monospace,monospace;letter-spacing:.08em;margin:1rem 0;word-break:break-all}}
.fp{{font:13px ui-monospace,monospace;color:#333;word-break:break-all}}
.noqr{{color:#a00;font-size:14px}} svg{{display:block;margin:1rem 0;max-width:260px;height:auto}}
p{{margin:.5rem 0}} @media print{{body{{margin:0}} .card{{border-width:1px}}}}
</style></head><body><div class="card">
<h1>Tepna night card</h1>
<p class="sub">Box <b>{e(box_id)}</b> · card key <b>{key_id}</b></p>
<p>Type this code the first time you open a night from this box. Keep this card with your other health papers; a photo of it is a valid card.</p>
<div class="code">{e(code)}</div>
{qr_block}
<p class="fp">Box signature fingerprint<br>{e(fingerprint)}</p>
<p>Lost this card? The box can show it again. Think it was copied? The box can issue key {key_id + 1}; nights sealed under key {key_id} stay readable with this card.</p>
</div></body></html>
"""


def card_dir(root: str) -> str:
    """Where the patient card is written: a folder of its own, never the seal outbox.

    The card carries the key that opens every seal, and the outbox is the folder a patient points a sync
    client at. Side by side, the provider that holds the seals holds their key as well."""
    return os.path.join(root, "card")


def card_name(box_id: str, key_id: int) -> str:
    return f"{box_id}-card-k{key_id}.html"


def cards_in_outbox(outbox: str) -> list[str]:
    """Cards that an earlier version left beside the seals. Named for the operator, never deleted here."""
    try:
        return sorted(n for n in os.listdir(outbox) if _CARD_RE.search(n))
    except OSError:
        return []


def write_card(folder: str, *, box_id: str, store: dict, signing_key: ec.EllipticCurvePrivateKey) -> str:
    kid, key = current_card_key(store)
    fp = F.fingerprint(_seal.public_raw(signing_key))
    page = render_card_html(box_id=box_id, key_id=kid, card_key=key, fingerprint=fp, qr=qr_svg(F.card_code_encode(key)))
    os.makedirs(folder, mode=0o700, exist_ok=True)
    path = os.path.join(folder, card_name(box_id, kid))
    tmp = path + ".part"
    with open(tmp, "wb") as fh:  # bytes, so the locale of the box cannot choose the encoding
        fh.write(page.encode())
    os.replace(tmp, path)
    return path


# ── (3) extra_info ───────────────────────────────────────────────────────────────────────────────────


def extra_info(cfg: dict, *, version: str | None, commit: str | None, revision: int) -> dict[str, str]:
    """bag-info fields, each read from where it lives; `null` when it does not (§∅)."""
    devs = []
    for d in cfg.get("devices") or []:
        if isinstance(d, dict):
            ident = " ".join(str(d.get(k)) for k in ("vendor", "model", "device_id") if d.get(k))
            if ident:
                devs.append(ident)
    consent = consent_value(cfg)
    return {
        "Tepna-Capture-Host-Version": version if version else "null",
        "Tepna-Capture-Host-Commit": commit if commit else "null",
        "Tepna-Device-Inventory": "; ".join(devs) if devs else "null",
        "Tepna-Research-Consent": "null" if consent is None else consent,
        "Tepna-Seal-Revision": str(int(revision)),
    }


def consent_value(cfg: dict) -> str | None:
    """`seal.research_consent` as the header/bag value: 'yes' | 'no' | None (not asked — never a default).

    Any other word raises. A `no` for `Yes` is a refusal that nobody gave, in a signed header, and a null
    says that nobody asked (Heron, read 30 B3; Tern #24884)."""
    c = (cfg.get("seal") or {}).get("research_consent")
    if c is None:
        return None
    if c is True or c == "yes":
        return "yes"
    if c is False or c == "no":
        return "no"
    raise SealBoxError(f"seal.research_consent is {repr(c)[:60]}, and the config takes true, false or null")


def box_id_of(cfg: dict) -> str:
    bid = (cfg.get("seal") or {}).get("box_id")
    return str(bid) if bid else socket.gethostname()


def outbox_from_cfg(cfg: dict, root: str) -> str:
    """The directory the seals are written to: `seal.outbox`, else `<root>/outbox`.

    One reader for the sealer and for the storage report, so the report sizes the tree the sealer fills."""
    return (cfg.get("seal") or {}).get("outbox") or os.path.join(root, "outbox")


# ── the decision per night ────────────────────────────────────────────────────────────────────────────


def night_signature(night_dir: str) -> tuple[int, int]:
    """(files, bytes) the way `seal_night` counts them — what the header records — so a post-close writer
    is detected by comparing this with the sealed header, no hashing of hundreds of MB per tick."""
    files = _seal._night_files(night_dir)
    return len(files), sum(os.path.getsize(p) for _, p in files)


def captured_signature(night_dir: str) -> dict:
    """What a seal of this night is current FOR: the captured files and their bytes, and WHICH of the box's
    own records stand beside them.

    THE BOX RE-JUDGES A NIGHT AFTER IT CLOSED, AND THAT IS NOT NEW DATA. Each deploy that changes a judge
    rewrites the verdict files in every night folder of the window (`nightarchive._BOX_DERIVED` is that
    list). `night_signature` counts their bytes, so each re-judge read as a post-close writer. Measured on
    the capture box 2026-12-16: 19 to 30 settled nights got a new seal each day, and the seal of 2026-11-16
    stood at revision 13 five days after its first one, with no captured byte changed.

    So a box record counts by its PRESENCE: a verdict that arrives after the first seal gets one re-issue,
    and a rewritten one gets none. The journals (`*.jsonl`) and the push marker do not count."""
    files, size, records = 0, 0, []
    for rel, path in _seal._night_files(night_dir):
        if rel not in _nightarchive._BOX_DERIVED:
            files += 1
            size += os.path.getsize(path)
        elif rel.endswith(".json"):
            records.append(rel)
    return {"files": files, "bytes": size, "records": records}


def captured_names(night_dir: str, card_key: bytes) -> list[str]:
    """One keyed digest per captured file name, sorted. `captured_signature` holds totals only, so a night
    that lost one file and got a larger one looked like growth, and its re-issue dropped the lost file.

    A DIGEST AND NOT THE NAME: the record is plain text beside an encrypted seal, it goes to each copy target,
    and a capture name holds the device id. The key is the card key of the seal, so only a holder of the card
    can test a name. A `.part` or a `.tmp` name is a write in progress that its finished name replaces, so it does not count."""
    return sorted(
        hmac.new(card_key, b"tepna-captured-name:" + os.fsencode(rel), hashlib.sha256).hexdigest()[:16]
        for rel, _path in _seal._night_files(night_dir)
        if rel not in _nightarchive._BOX_DERIVED and not rel.endswith((".part", ".tmp"))
    )


def sealed_record(verdict_path: str, header: Any) -> dict | None:
    """The `result` of the write that produced the standing seal, or None when no record speaks for THIS
    revision: a seal from before the counts, or a record beside a seal that an operator restored. A later refusal writes its own object to the same path and carries this one as `standing`:
    without it the refusal of a smaller night held for one pass, and the next pass replaced the seal."""
    try:
        with open(verdict_path, encoding="utf-8") as fh:
            result = json.load(fh)["result"]
        result = result.get("standing", result)
        # a header that could not be read this time names no revision: the record is kept, and the next pass that
        # reads the seal compares it
        revision = header.get("revision", result["revision"])
        return result if result["revision"] == revision and "captured" in result else None
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        # no readable record is an absent one: the header's counts decide. No seal (`header` is None) has no record.
        return None


def existing_header(seal_path: str) -> dict | None:
    """The existing seal's header; None ONLY when there is no seal file.

    ∅ AN UNREADABLE SEAL IS NOT AN ABSENT ONE (ABSENCE-SURVEY f5db1b76cdf4). This returned None for both, so a
    seal that existed and could not be read was re-sealed as revision 1 under the current card key — a signed
    record replaced with no trace of the one it replaced, and the "verdict names it" this comment promised
    was never written. It now returns `{"_unreadable": <why>}`, and `seal_or_reissue` refuses that night."""
    if not os.path.exists(seal_path):
        return None
    try:
        return _unseal.read_header(seal_path)
    except Exception as e:  # noqa: BLE001 — named below, per night; one bad seal must not stop the others
        return {"_unreadable": f"{type(e).__name__}: {e}"}


def closed_at_ms(night_dir: str) -> int | None:
    """The night's close as floating wall-clock ms (Clock Contract): the newest CAPTURED file's mtime, local
    civil time encoded as if UTC. A box record is not a capture: a re-judge rewrites it weeks later, and its
    mtime then dated the signed close of a November night in December. **None when no mtime could be read** — the close instant was not measured.

    §∅: this used `default=time.time()`, so a directory yielding no mtime got the SEAL time written into
    the sealed header as `closedAt` — a fabricated measurement inside a SIGNED artifact, which every
    downstream reader (unseal, the Dex consuming the night) takes as the instant the night closed. The
    value is in-band: a plausible timestamp, indistinguishable from a real one, off by however long the
    night sat before sealing.

    The empty-directory case is already refused upstream (`n_files == 0` → NOT_RUN), so the reachable
    path is the TOCTOU: files counted by `night_signature`, gone by the time this runs. A per-file
    `OSError` is therefore skipped rather than raised — a file that vanished between the listing and the
    `getmtime` is not a close time either — and if nothing is left the answer is absence, not now."""
    mtimes = []
    for rel, path in _seal._night_files(night_dir):
        if rel in _nightarchive._BOX_DERIVED:
            continue
        try:
            mtimes.append(os.path.getmtime(path))
        except OSError:
            continue  # vanished under us — not a close time, and not a reason to raise
    if not mtimes:
        return None
    local = _dt.datetime.fromtimestamp(max(mtimes))
    return int(local.replace(tzinfo=_dt.timezone.utc).timestamp() * 1000)


def seal_or_reissue(
    night_dir: str,
    *,
    outbox: str,
    box_id: str,
    night: str,
    store: dict,
    signing_key: ec.EllipticCurvePrivateKey,
    cfg: dict,
    version: str | None,
    commit: str | None,
    now: _dt.datetime | None = None,
) -> dict:
    """Seal a settled night, or re-issue it when the directory moved since the last seal. Returns the
    `tepna.verdict/1` object, also written beside the seal as `<seal>.verdict.json` — except
    NOT_APPLICABLE, which leaves the write-time record (and its sha256) in place for seal_audit.py:

      PASS            written (revision N) and verified end to end with the reader
      NOT_APPLICABLE  the existing seal still matches the directory — nothing to do (the common case)
      FAIL            the freshly written seal did NOT verify — the temp file is removed, the previous
                      seal (if any) is kept, and the reason is the reader's refusal kind
      NOT_RUN         a precondition is missing (the night has no files; the night's keyId is not in
                      the store); the record of a standing seal stays in place, as for NOT_APPLICABLE
      UNKNOWN         the sealer raised, the standing seal or the night cannot be judged, or the config
                      holds a consent word that is no answer
    """
    final = os.path.join(outbox, f"{box_id}-{night}.tepna")
    vpath = final + ".verdict.json"
    evidence = [TOOL, "capture-host/seal.py", "capture-host/unseal.py", final]
    n_files, n_bytes = night_signature(night_dir)
    header = existing_header(final)
    fp = F.fingerprint(_seal.public_raw(signing_key))

    def _obj(status, result, reason, checked=1):
        return _verdict.make(
            gate=GATE,
            status=status,
            population={"checked": checked, "eligible": 1, "excluded": 1 - checked},
            criterion=CRITERION,
            result=result,
            evidence=evidence,
            reason=reason,
            tool=TOOL,
            commit=commit,
        )

    # A refusal goes over the record of the standing seal, so it carries that record. A NOT_RUN can carry no
    # result (the verdict contract), so with a record to keep it is returned and not written.
    standing = sealed_record(vpath, header)

    def _emit(status, result, reason, checked=1):
        if status == "NOT_RUN" and standing is not None:
            return _obj(status, None, reason, checked)
        if status != "PASS" and standing is not None:
            result = {**(result or {}), "standing": standing}
        obj = _obj(status, result, reason, checked)
        try:
            os.makedirs(outbox, exist_ok=True)  # a refusal before the first seal has a place for its record too
            _verdict.write(vpath, obj)
        except OSError:
            log.warning("seal: could not write %s", vpath, exc_info=True)
        return obj

    if n_files == 0:
        return _emit("NOT_RUN", None, f"{night_dir} holds no files — nothing to seal", checked=0)
    captured = captured_signature(night_dir)
    if captured["files"] == 0:
        return _emit(
            "NOT_RUN",
            None,
            f"{night_dir} holds no captured file, only {n_files} record(s) the box wrote about it — nothing to seal",
            checked=0,
        )
    if header is not None and "_unreadable" in header:
        return _emit(
            "UNKNOWN",
            None,
            f"the existing seal {final} cannot be read ({header['_unreadable']}) — it is NOT replaced: a signed "
            "record is overwritten only by an operator",
            checked=0,
        )
    if header is not None and ("revision" not in header or "keyId" not in header):
        return _emit(
            "UNKNOWN",
            None,
            f"the existing seal {final} carries no revision/keyId — the next revision and its card key are unknown, "
            "so it is NOT replaced",
            checked=0,
        )
    # BEFORE the two "nothing to do" answers: a night that lost one file and got another of the same size has
    # equal totals, and the answer "still matches" hid the loss.
    if header is not None:
        ck = card_key_for(store, int(header["keyId"]))
        names = captured_names(night_dir, ck) if ck is not None else None  # no key: the counts decide
        shrunk = _shrunk(header, standing, captured, names, n_files)
        if shrunk is not None:
            return _emit(
                "UNKNOWN",
                None,
                f"the night holds fewer {shrunk} than seal revision {header['revision']} — a delete that stopped "
                "half way leaves this, so the complete seal is NOT replaced: only an operator re-seals a smaller night",
                checked=0,
            )
    # A header without its counts cannot show the seal is current: a missing count matches nothing (∅), it is
    # not compared as a -1 that only happens never to equal a real count.
    seen_files, seen_bytes = (header or {}).get("files"), (header or {}).get("bytes")
    if header is not None and (standing or {}).get("captured") == captured:
        return _obj(
            "NOT_APPLICABLE",
            None,
            f"seal revision {header['revision']} still matches the captures ({captured['files']} files, "
            f"{captured['bytes']} bytes)",
        )
    if (
        header is not None
        and seen_files is not None
        and seen_bytes is not None
        and (int(seen_files), int(seen_bytes)) == (n_files, n_bytes)
    ):
        # NOT PERSISTED. The file beside the seal is the record of the write that produced it: the PASS
        # object, with the verified seal's sha256 that the nightly audit (seal_audit.py) checks the bytes
        # against. The poller asks this question of every settled night every tick, so writing the answer
        # replaced that record within one poll interval.
        return _obj(
            "NOT_APPLICABLE",
            None,
            f"seal revision {header.get('revision')} still matches the directory ({n_files} files, {n_bytes} bytes)",
        )
    # Before any key is touched. The night stays as it is and gets its seal after a person corrects the word.
    try:
        consent = consent_value(cfg)
    except SealBoxError as e:
        return _emit("UNKNOWN", None, f"{e} — no seal is written until a person corrects the word", checked=0)
    revision = 1 if header is None else int(header["revision"]) + 1
    if header is None:
        key_id, card_key = current_card_key(store)
    else:
        key_id = int(header["keyId"])
        ck = card_key_for(store, key_id)
        if ck is None:
            return _emit(
                "NOT_RUN",
                None,
                f"the existing seal is under card keyId {key_id}, which the store no longer holds",
                checked=0,
            )
        card_key = ck
    # Measured BEFORE the seal, so an unmeasurable close refuses instead of being written as `now`.
    # Reuses the NOT_RUN branch above rather than teaching the signed header a null `closedAt`: the
    # precondition is the same one (`the night has no files`), discovered a few lines later because the
    # directory changed under us.
    closed = closed_at_ms(night_dir)
    if closed is None:
        return _emit(
            "NOT_RUN",
            None,
            f"{night_dir} yielded no readable file mtime — its {captured['files']} counted capture(s) vanished "
            f"before the seal, so the night's close instant cannot be measured",
            checked=0,
        )
    names = captured_names(night_dir, card_key)  # before the seal, as the counts are
    # A first seal goes to a temp name as well (Shrike report 844 F1): written to its final name, it sat
    # in the synced outbox before the reader verified it, and a FAIL unlinked a file a client may hold.
    target = final + (".part" if header is None else ".rev.part")
    try:
        os.makedirs(outbox, exist_ok=True)
        _seal.seal_night(
            night_dir,
            target,
            box_id=box_id,
            night=night,
            card_key=card_key,
            key_id=key_id,
            signing_key=signing_key,
            consent=consent,
            revision=revision,
            closed_at_ms=closed,
            now=now or _dt.datetime.now(),
            extra_info=extra_info(cfg, version=version, commit=commit, revision=revision),
        )
        check = _unseal.verdict(target, card_key=card_key, pinned_fingerprint=fp, known_revision=revision)
    except Exception as exc:  # noqa: BLE001 — a crash is not a verdict
        if os.path.exists(target):
            os.unlink(target)
        return _verdict.unknown(gate=GATE, criterion=CRITERION, evidence=evidence, tool=TOOL, exc=exc)
    seal_sha = _sha256_file(target)
    result = {
        "revision": revision,
        "keyId": key_id,
        "files": n_files,
        "bytes": n_bytes,
        "captured": captured,
        "names": names,
        "fingerprint": fp,
        "reader": check.get("status"),
        "sha256": seal_sha,
    }
    if check.get("status") != "PASS":
        os.unlink(target)  # a seal that does not verify never reaches the outbox name
        return _emit("FAIL", result, f"the written seal did not verify: {check.get('reason')}")
    os.replace(target, final)  # the outbox name holds only a verified seal, and a revision only a verified successor
    # THE ANCHOR SIDECAR, written beside the seal and never into it (`seal_anchor.py` says why the
    # header's `anchor` field cannot hold one). The box has no outbound network at close, so the record
    # names that absence rather than leaving a reader to read `null` as "nobody tried" (§∅). A re-issue
    # rewrites it, and drops any proof adopted for the revision this one replaced.
    try:
        _anchor.write(final, seal_sha, proof=None, reason="no-transport-at-close")
    except OSError as exc:  # noqa: BLE001 — the seal itself is written and verified; this is a record
        log.warning("seal: the anchor sidecar for %s was not written (%s)", night, exc)
    log.info(
        "seal: %s revision %d written (%d files, %d bytes, keyId %d) — verified",
        night,
        revision,
        n_files,
        n_bytes,
        key_id,
    )
    return _emit("PASS", result, None)


def _shrunk(header: dict, standing: dict | None, captured: dict, names: list[str] | None, n_files: int) -> str | None:
    """What the night lost since its seal, as words for the reason (`captured files (4 of 6)`), or None.

    A re-issue replaces the standing seal, and the seal is the record that stays after retention removes
    the night. `prune_old_nights` can stop half way through a night (a permission error), and a re-issue
    of what remains replaced the complete seal with a smaller one (Heron, read 30 B1). The write-time
    record names the captured counts of the seal. With no record for this revision, the header's file
    count decides, and not its bytes: those include the box's own records, which a re-judge rewrites.

    THE NAMES DECIDE AS WELL: one lost file beside a new larger one lowers neither total. A record from before
    the names holds counts only, and so does a night whose card key the store no longer holds."""
    record = standing or {}
    sealed, sealed_names = record.get("captured"), record.get("names")
    if sealed is not None:
        for what in ("files", "bytes"):
            if captured[what] < sealed[what]:
                return f"captured {what} ({captured[what]} of {sealed[what]})"
        if names is not None and sealed_names is not None:
            kept = len(set(sealed_names).intersection(names))
            if kept < len(sealed_names):
                return f"of the captured files by name ({kept} of {len(sealed_names)})"
        return None
    seen = header.get("files")
    if seen is not None and n_files < int(seen):
        return f"files ({n_files} of {int(seen)})"
    return None


def remove_partials(outbox: str, box_id: str) -> list[str]:
    """Remove the temp files of a seal write that never finished: the names it returns.

    The child writes `<seal>.part` or `<seal>.rev.part`, and `seal_night` adds one `.part` more. A child
    killed at the time-out runs no more code, so those files stayed in the synced outbox, and a night that
    retention removed first got no later seal to clean them up (Heron, read 30 B2). The poller seals one
    night at a time, so before it starts a child no write of this box is in flight."""
    partial = re.compile(re.escape(box_id) + r"-\d{4}-\d{2}-\d{2}\.tepna(\.rev)?\.part(\.part)?")
    try:
        names = sorted(os.listdir(outbox))
    except FileNotFoundError:
        return []
    gone = []
    for name in names:
        if partial.fullmatch(name):
            try:
                os.unlink(os.path.join(outbox, name))
            except FileNotFoundError:  # gone between the list and the unlink: nothing is left to remove
                continue
            gone.append(name)
    return gone


def _clear_partials(outbox: str, box_id: str) -> None:
    """`remove_partials`, logged: before each child, and after a child that ended with no verdict."""
    try:
        gone = remove_partials(outbox, box_id)
    except OSError as exc:  # a record of a failed write; it must not stop the seal of the next night
        log.warning("seal: the temp files in %s were not removed (%s)", outbox, exc)
        return
    if gone:
        log.warning("seal: removed %d temp file(s) of an unfinished seal write: %s", len(gone), ", ".join(gone))


def _sha256_file(path: str) -> str:
    """The sealed file's own digest, streamed at constant memory. `hashlib.file_digest` owns the read
    loop: a hand-written sentinel loop turns into a loop that never ends under the mutation gate
    (UNDECIDED, not killed), so the gate reports no verdict for it."""
    with open(path, "rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


# ── THE SEAL RUNS IN A CHILD PROCESS ─────────────────────────────────────────────────────────────────
# Measured 2026-09-22 on rig with the real 2026-09-17 night: 916 MB of captures → peak RSS +1 971 MB
# (2.15× the night) for 22.6 s, because phase A's `seal_night` holds the bag, its zip and the ciphertext
# as bytes. Inside the daemon — the process holding every BLE link, on a 15 GB box whose 09:00 QC digest
# already peaks at 1.3 GB — a 2 GB night is ≥ 4 GB resident. So the daemon never seals in-process: it
# spawns this module as a child with the job on stdin, reads ONE verdict object from stdout, and the
# child's peak returns to the box when it exits. The child is the same code path (`seal_or_reissue`);
# the parent never sees the night's bytes. A child that dies, times out, or prints something that is
# not a verdict is UNKNOWN with that as the reason — never a silent skip and never a fabricated PASS.

SEAL_SUBPROCESS_TIMEOUT_S = 1800.0


def seal_job_main(stdin_text: str) -> str:
    """The child's whole life: parse the job, seal, print the verdict. Pure of I/O beyond the seal."""
    job = json.loads(stdin_text)
    signing_key, _ = load_or_create_signing_key(job["key_dir"])
    store, _ = load_or_create_card_store(job["key_dir"])
    obj = seal_or_reissue(
        job["night_dir"],
        outbox=job["outbox"],
        box_id=job["box_id"],
        night=job["night"],
        store=store,
        signing_key=signing_key,
        cfg=job.get("cfg") or {},
        version=job.get("version"),
        commit=job.get("commit"),
    )
    return json.dumps(obj)


def attempt_raised(e: Exception) -> dict:
    """The answer for a night whose seal attempt raised and so left no verdict: UNKNOWN, with the error as
    the reason. The poller holds that night like each other UNKNOWN and goes on to the next one."""
    return {"status": "UNKNOWN", "at": _utc_now_iso(), "result": None, "reason": f"the attempt raised {e!r}"}


def seal_in_subprocess(
    night_dir: str,
    *,
    outbox: str,
    box_id: str,
    night: str,
    key_dir: str,
    cfg: dict,
    version: str | None,
    commit: str | None,
    python: str | None = None,
    timeout_s: float = SEAL_SUBPROCESS_TIMEOUT_S,
    run=None,
) -> dict:
    """Run `seal_or_reissue` for one night in a child interpreter and return its verdict object."""
    import subprocess
    import sys

    job = {
        "night_dir": night_dir,
        "outbox": outbox,
        "box_id": box_id,
        "night": night,
        "key_dir": key_dir,
        "cfg": {"devices": cfg.get("devices") or [], "seal": cfg.get("seal") or {}},
        "version": version,
        "commit": commit,
    }
    evidence = [TOOL, "capture-host/seal.py", "capture-host/unseal.py", os.path.join(outbox, f"{box_id}-{night}.tepna")]
    argv = [python or sys.executable, os.path.abspath(__file__), "--seal-job"]
    _clear_partials(outbox, box_id)
    try:
        r = (run or subprocess.run)(
            argv,
            input=json.dumps(job),
            capture_output=True,
            text=True,
            timeout=timeout_s,
            cwd=os.path.dirname(os.path.abspath(__file__)),
        )
    except subprocess.TimeoutExpired:
        _clear_partials(outbox, box_id)
        return _verdict.make(
            gate=GATE,
            status="UNKNOWN",
            population={"checked": 0, "eligible": 1, "excluded": 1},
            criterion=CRITERION,
            result=None,
            evidence=evidence,
            tool=TOOL,
            commit=commit,
            reason=f"the seal child exceeded {timeout_s:.0f} s and was killed — nothing swapped in",
        )
    except OSError as exc:
        return _verdict.make(
            gate=GATE,
            status="UNKNOWN",
            population={"checked": 0, "eligible": 1, "excluded": 1},
            criterion=CRITERION,
            result=None,
            evidence=evidence,
            tool=TOOL,
            commit=commit,
            reason=f"the seal child could not be started: {exc!r}",
        )
    if r.returncode != 0:
        _clear_partials(outbox, box_id)
        tail = (r.stderr or "").strip().splitlines()[-1:] or ["(no stderr)"]
        return _verdict.make(
            gate=GATE,
            status="UNKNOWN",
            population={"checked": 0, "eligible": 1, "excluded": 1},
            criterion=CRITERION,
            result=None,
            evidence=evidence,
            tool=TOOL,
            commit=commit,
            reason=f"the seal child exited {r.returncode}: {tail[0][:200]}",
        )
    try:
        obj = json.loads(r.stdout)
        _verdict.validate(obj)
    except (ValueError, TypeError) as exc:
        return _verdict.make(
            gate=GATE,
            status="UNKNOWN",
            population={"checked": 0, "eligible": 1, "excluded": 1},
            criterion=CRITERION,
            result=None,
            evidence=evidence,
            tool=TOOL,
            commit=commit,
            reason=f"the seal child printed something that is not a verdict: {exc}",
        )
    return obj


if __name__ == "__main__":  # pragma: no cover — the child seam; seal_job_main is tested directly
    import sys as _sys

    if _sys.argv[1:] == ["--seal-job"]:
        _sys.stdout.write(seal_job_main(_sys.stdin.read()))
        raise SystemExit(0)
    _sys.stderr.write("usage: sealbox.py --seal-job  (job JSON on stdin; the daemon's seal child)\n")
    raise SystemExit(2)
