# tepna-capture — verdict.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`tepna.verdict/1` — a gate answers in ONE fixed shape; prose is explanation, not the API.

VERDICT-CONTRACT-2026-09-21 §1, owner 2026-09-21: *"a downstream machine cannot reliably distinguish
PASS / FAIL / NOT RUN / NOT APPLICABLE / UNDERPOWERED / SHORTFALL / UNKNOWN without parsing prose. That
is dangerous."* The box-side nightly gates are the first thing a clinician or the sealed-night reader
will ever see, so they emit the object beside the file they already write.

This module is the Python half of the contract: `make()` builds an object, `validate()` refuses a
malformed one, `write()` puts it beside a report atomically. `validate()` and `verdict.js` give the same
answer for each object in `tests/vectors/verdict-cases.json`: `tests/test_verdict_parity.py` reads that
list here and `tests/verdict-parity-tests.mjs` reads it in the JS lane. The rules that matter most are
the ones that refuse the examined-nothing shape:

  · `status` is one of EXACTLY seven values — no synonyms, no case variants.
  · `population` is three integers with `checked + excluded == eligible` (an equality, not a floor —
    memory `gate-must-publish-its-denominator`).
  · a PASS with `checked == 0`, an empty `evidence`, or a non-null `reason` is invalid: that is a pass
    about nothing, refused at the type level. Every other status REQUIRES a reason.
  · `producedBy.commit` is a 7–40 hex sha, or null WITH a `commitReason` (absence says why).
  · `criterion` names the rule, threshold, unit and direction, and it was written before the
    measurement (memory `pre-state-the-threshold`) — the builders in nightqc.py carry theirs as
    module constants for exactly that reason. A null threshold is legal only under a status that
    judges nothing (`BANDLESS_STATUSES`), and it owes a `thresholdReason`.
  · `status` is the one field that decides: a field named in `RESULT_NAMES` holds no status word.
  · a PASS that names its judged quantity after its criterion (`result[criterion.name]`) holds a
    finite number there, and the number meets the threshold. A PASS, FAIL or SHORTFALL holds a
    result that is not empty.
  · a string that the contract requires holds more than blanks.

`at` is a REAL UTC instant — provenance of the run, not a floating recording time — so the Clock
Contract's floating rule does not apply here, and this docstring says so as §1 asks. Its one form is
`YYYY-MM-DDTHH:MM:SS[.fff]Z` with a date and a time that exist.
"""

from __future__ import annotations

import datetime as _dt
import json
import math
import os
import re

import build_id

SCHEMA = "tepna.verdict/1"
STATUSES = ("PASS", "FAIL", "SHORTFALL", "UNDERPOWERED", "NOT_RUN", "NOT_APPLICABLE", "UNKNOWN")
DIRECTIONS = ("lte", "gte", "eq", "within")
#: The statuses that judge nothing, so a null threshold is legal under them — `verdict.js BANDLESS_STATUSES`.
BANDLESS_STATUSES = ("UNKNOWN", "NOT_RUN", "NOT_APPLICABLE")
SCOPES = ("internal", "publishable")
CONTRIBUTION_METHODS = ("leave-one-out", "analytic", "decomposition")
#: How far a share may sit from |delta| / sum of |delta| — `verdict.js SHARE_TOL`.
SHARE_TOL = 1e-9
_SHA = re.compile(r"[0-9a-f]{7,40}")
#: `verdict.js ISO_UTC_RE`. `[0-9]` and not `\d`: in Python `\d` also takes a digit that is not ASCII.
_ISO_UTC = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]+)?Z")
#: A field with one of these names states a result, so a status word in it is a SECOND STATUS —
#: `verdict.js RESULT_NAMES`. Lower case; the key is compared in any case.
#: THE LIMIT: `validate` reads these names at the top level only, and only a text that is a status word. A
#: second status below the top level, under another name, or in another word passes. Do not add names for such
#: a shape, because the list can never be complete. `status` is the only field that decides.
RESULT_NAMES = ("verdict", "outcome", "state", "result_status", "overall")
NO_GIT_REASON = "the tree this ran in is not a git checkout (build_id.probe found no sha)"

_commit: str | None | bool = False  # False = not probed yet; None = probed, no .git


def commit_sha(repo_dir: str | None = None) -> str | None:
    """The short sha of the tree this code runs in, probed ONCE (a subprocess); None when git cannot
    say (a tarball deploy) — and the object then carries null, never a placeholder."""
    global _commit
    if _commit is False:
        here = repo_dir or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        _commit = build_id.probe(here).get("git")
    return _commit  # type: ignore[return-value]


def make(
    *,
    gate: str,
    status: str,
    population: dict,
    criterion: dict,
    result,
    evidence: list,
    reason: str | None,
    tool: str,
    commit: str | None = None,
    at: str | None = None,
    contributions: dict | None = None,
) -> dict:
    """Build a `tepna.verdict/1` object and validate it. Raises ValueError on a malformed one — a gate
    that cannot state its verdict in the shape has not stated it.

    `contributions` is the contract's one OPTIONAL block (`decomposition` builds it). With `None` the key
    does not exist, so a gate that attributes nothing writes the bytes it wrote before."""
    obj = {
        "schema": SCHEMA,
        "gate": gate,
        "status": status,
        "population": dict(population),
        "criterion": dict(criterion),
        "result": result,
        "evidence": list(evidence),
        "reason": reason,
        "producedBy": _produced_by(tool, commit_sha() if commit is None else commit),
        "at": at or _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "scope": "internal",
    }
    if contributions is not None:
        obj["contributions"] = contributions
    validate(obj)
    return obj


def _shares(deltas: list) -> list:
    """|delta| / sum of |delta| per input. ONE UNKNOWN TERM MAKES EVERY SHARE NULL (§∅): the sum is
    unknown with it, and a share over the terms that did run would manufacture a denominator. All-zero
    deltas do the same, because 0/0 is not 0."""
    if any(d is None for d in deltas):
        return [None] * len(deltas)
    # One addition at a time, as `verdict.js` adds. The builtin `sum` corrects the rounding of floats,
    # so its total can differ in the last bit, and a share at the limit of `SHARE_TOL` then got two
    # answers.
    total = 0.0
    for d in deltas:
        total += abs(d)
    return [abs(d) / total if total else None for d in deltas]


def decomposition(of: str, unit: str, terms: list) -> dict | None:
    """The `contributions` block of a figure that is a SUM or a COUNT (VERDICT-CONTRIBUTIONS-2026-10-04 §1).

    `terms` is `(key, delta, reason)` per input, in the order a reader sees them. `delta` is the input's own
    term in the figure's unit, or `None` with the reason it is unknown. Fewer than two terms return `None`:
    there is nothing to attribute. The first of equal largest terms is `dominant`."""
    if len(terms) < 2:
        return None
    shares = _shares([d for _k, d, _why in terms])
    inputs = [
        {"key": k, "share": s, "delta": d} if d is not None else {"key": k, "share": s, "delta": d, "reason": why}
        for (k, d, why), s in zip(terms, shares)
    ]
    known = None not in shares
    return {
        "of": of,
        "unit": unit,
        "method": "decomposition",
        "inputs": inputs,
        "dominant": max(inputs, key=lambda i: i["share"])["key"] if known else None,
    }


def _produced_by(tool: str, commit: str | None) -> dict:
    """{tool, commit} — or, when the tree is not a checkout, {tool, commit: null, commitReason}: absence
    says why (§∅), and verdict.js refuses a bare null."""
    if commit is None:
        return {"tool": tool, "commit": None, "commitReason": NO_GIT_REASON}
    return {"tool": tool, "commit": commit}


def unknown(*, gate: str, criterion: dict, evidence: list, tool: str, exc: BaseException) -> dict:
    """A crash is not a verdict: the catch-all shape, naming the exception."""
    return make(
        gate=gate,
        status="UNKNOWN",
        population={"checked": 0, "eligible": 0, "excluded": 0},
        criterion=criterion,
        result=None,
        evidence=evidence,
        reason=f"the gate raised {type(exc).__name__}: {exc}",
        tool=tool,
    )


#: The characters that JavaScript `trim` removes: its white space and its line ends. `str.strip()` with
#: no argument has a different set. It removes U+001C to U+001F and U+0085, which `trim` keeps, and it
#: keeps U+FEFF, which `trim` removes. One object then got two answers (board #20995, cause c).
BLANKS = (
    "\t\n\x0b\x0c\r \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000\ufeff"
)


def _text(value) -> bool:
    """A string that holds more than blanks — `verdict.js _nonEmpty`."""
    return isinstance(value, str) and bool(value.strip(BLANKS))


def _number(value) -> bool:
    """A finite number. A bool is an int in Python, and it is no number here.

    An int above the float range makes `math.isfinite` raise an OverflowError. JSON can hold such an
    int, and `verdict.js` reads it as an infinity, so it is no number here (board #20995, cause a)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _count(value) -> bool:
    """A whole number that is not negative — `verdict.js` asks `Number.isInteger`.

    JavaScript has one number type, so `1.0` in a JSON file is the integer 1 there. Python reads it
    as a float, and a float that is a whole number is a count here too (board #20995, cause d)."""
    return _number(value) and value >= 0 and (isinstance(value, int) or value.is_integer())


def _off(got, want) -> bool:
    """Whether `got` is further from `want` than `SHARE_TOL`. A NaN is off, because it is not near anything."""
    return not abs(got - want) <= SHARE_TOL


def _is_instant(at) -> bool:
    """`at` in the one form `YYYY-MM-DDTHH:MM:SS[.fff]Z`, with a date and a time that exist.

    `fromisoformat` took a blank in place of the T, the basic format and a date alone, and the old
    check of the last character took `\n` after no Z at all. The pattern alone takes month 99."""
    m = _ISO_UTC.fullmatch(at) if isinstance(at, str) else None
    if m is None:
        return False
    year, month, day, hour, minute, second = (int(g) for g in m.groups())
    try:
        _dt.datetime(year, month, day, hour, minute, second)
    except ValueError:
        return False
    return True


def _meets(value, crit: dict) -> bool:
    """Does `value` meet the criterion — `verdict.js _meets`. The threshold is valid at each call."""
    direction, thr = crit["direction"], crit["threshold"]
    if direction == "lte":
        return value <= thr
    if direction == "gte":
        return value >= thr
    if direction == "eq":
        return value == thr
    return thr[0] <= value <= thr[1]


def _non_finite_at(x, at: str) -> str | None:
    """The path of the first NaN or infinity inside `x`, or None. `json.dump` writes such a value as the
    bare token `NaN` or `Infinity`, and `JSON.parse` then refuses the whole file."""
    if isinstance(x, float) and not math.isfinite(x):
        return at
    items = x.items() if isinstance(x, dict) else enumerate(x) if isinstance(x, (list, tuple)) else ()
    return next((hit for k, v in items if (hit := _non_finite_at(v, f"{at}.{k}"))), None)


def _check_threshold(crit: dict, status: str) -> None:
    """Refuse a criterion whose threshold is no test. A null threshold is a stated absence: it is legal
    only under a status that judges nothing, and it carries its reason (§∅)."""
    thr = crit["threshold"]
    if thr is None and status in BANDLESS_STATUSES:
        why = crit.get("thresholdReason")
        if not _text(why):
            raise ValueError("a null criterion.threshold must carry a non-empty criterion.thresholdReason")
        return
    if "thresholdReason" in crit:
        raise ValueError(f"criterion.thresholdReason explains a null threshold under {BANDLESS_STATUSES} only")
    if crit["direction"] == "within":
        if not (isinstance(thr, list) and len(thr) == 2 and all(_number(x) for x in thr)):
            raise ValueError("criterion.threshold for 'within' must be a finite [lo, hi] pair")
        if thr[0] > thr[1]:
            raise ValueError(
                f"criterion.threshold for 'within' has its low limit {thr[0]} above its high limit {thr[1]},"
                " so no value can meet it"
            )
    elif not _number(thr):
        raise ValueError("criterion.threshold must be a finite number")


def validate(obj: dict) -> None:
    """Refuse anything that is not exactly the contract. Mirrors verdict.js."""
    if not isinstance(obj, dict) or obj.get("schema") != SCHEMA:
        raise ValueError(f"schema must be {SCHEMA!r}")
    if not _text(obj.get("gate")):
        raise ValueError("gate must be a non-empty string")
    st = obj.get("status")
    if st not in STATUSES:
        raise ValueError(f"status {st!r} is not one of {STATUSES}")
    for key, value in obj.items():
        if isinstance(key, str) and key != "status" and key.lower() in (*RESULT_NAMES, "status"):
            if isinstance(value, str) and value.strip(BLANKS).upper() in STATUSES:
                raise ValueError(f"{key!r}: {value!r} is a second status — `status` is the only field that decides")
    pop = obj.get("population")
    # A key that the contract does not name is legal in `population`, `criterion` and `producedBy`:
    # committed verdicts hold such keys, for example `prestatedIn`, to say where a limit came from
    # (Tern, board #21000). A required key with a wrong spelling is absent, so it is still a refusal.
    if not isinstance(pop, dict) or not {"checked", "eligible", "excluded"} <= set(pop):
        raise ValueError("population must hold {checked, eligible, excluded}")
    for k in ("checked", "eligible", "excluded"):
        if not _count(pop[k]):
            raise ValueError(f"population.{k} must be a non-negative integer")
    if pop["checked"] + pop["excluded"] != pop["eligible"]:
        raise ValueError("population: checked + excluded must equal eligible")
    crit = obj.get("criterion")
    if not isinstance(crit, dict) or not {"name", "threshold", "unit", "direction"} <= set(crit):
        raise ValueError("criterion must hold {name, threshold, unit, direction}")
    if crit["direction"] not in DIRECTIONS:
        raise ValueError(f"criterion.direction {crit['direction']!r} is not one of {DIRECTIONS}")
    if not _text(crit["name"]) or not isinstance(crit["unit"], str):
        raise ValueError("criterion.name must be a non-empty string and criterion.unit a string")
    _check_threshold(crit, st)
    if obj.get("result") is not None and not isinstance(obj["result"], dict):
        raise ValueError("result must be an object of measured quantities, or null")
    if (bad := _non_finite_at(obj.get("result"), "result")) is not None:
        raise ValueError(f"{bad} is not a finite number: an unmeasured quantity is null, with its reason")
    ev = obj.get("evidence")
    if not isinstance(ev, list) or not all(_text(e) for e in ev):
        raise ValueError("evidence must be a list of non-empty strings")
    reason = obj.get("reason")
    if st == "PASS":
        if reason is not None:
            raise ValueError("a PASS carries reason: null")
        if pop["checked"] == 0:
            raise ValueError("a PASS over checked: 0 is the examined-nothing shape")
        if not ev:
            raise ValueError("a PASS needs evidence")
        if obj.get("result") is None:
            raise ValueError("a PASS carries a result")
    elif not _text(reason):
        raise ValueError(f"a {st} requires a reason")
    if st in ("FAIL", "SHORTFALL"):
        if obj.get("result") is None:
            raise ValueError(f"a {st} carries a result — what was measured")
        if not ev:
            raise ValueError(f"a {st} needs evidence")
    if st in ("PASS", "FAIL", "SHORTFALL") and not obj["result"]:
        raise ValueError(f"a {st} carries an empty result — it names no measured quantity")
    # A result holds free names, so this rule can read it only when the producer names the judged
    # quantity after its criterion. A FAIL is not held: a gate can fail on a control while its main
    # figure meets the line.
    if st == "PASS" and crit["name"] in obj["result"]:
        got = obj["result"][crit["name"]]
        if not _number(got):
            raise ValueError(
                f"a PASS holds {got!r} at result.{crit['name']} — the judged quantity must be a finite number"
            )
        if not _meets(got, crit):
            raise ValueError(
                f"a PASS contradicts its own criterion: result.{crit['name']} is {got},"
                f" and the rule is {crit['direction']} {crit['threshold']}"
            )
    if st == "UNDERPOWERED" and not re.search("[0-9]", str(reason)):
        raise ValueError("an UNDERPOWERED reason names the minimum and the count as numbers")
    if st in ("NOT_RUN", "NOT_APPLICABLE") and obj.get("result") is not None:
        raise ValueError(f"a {st} carries result: null")
    pb = obj.get("producedBy")
    if not isinstance(pb, dict) or not {"tool", "commit"} <= set(pb) or not _text(pb["tool"]):
        raise ValueError("producedBy must be {tool, commit[, commitReason]}")
    if pb["commit"] is None:
        if not _text(pb.get("commitReason")):
            raise ValueError("producedBy.commit is null without a commitReason (say why)")
    elif not isinstance(pb["commit"], str) or not _SHA.fullmatch(pb["commit"]):
        raise ValueError("producedBy.commit is a 7–40 hex sha or null")
    if not _is_instant(obj.get("at")):
        raise ValueError("at must be a real UTC instant, ISO-8601 with Z")
    if obj.get("scope") not in SCOPES:
        raise ValueError(f"scope must be one of {SCOPES}")
    if obj.get("contributions") is not None:
        _validate_contributions(obj["contributions"])


def _validate_contributions(c) -> None:
    """The rules of `verdict.js _contributions`: shape, distinct keys, a reason beside every null, and
    shares and `dominant` that FOLLOW from the deltas instead of standing beside them."""
    if not isinstance(c, dict) or not set(c) >= {"of", "unit", "method", "inputs", "dominant"}:
        raise ValueError("contributions must be {of, unit, method, inputs, dominant}, or absent")
    if not _text(c["of"]) or not isinstance(c["unit"], str):
        raise ValueError("contributions.of must be a non-empty string and contributions.unit a string")
    if c["method"] not in CONTRIBUTION_METHODS:
        raise ValueError(f"contributions.method {c['method']!r} is not one of {CONTRIBUTION_METHODS}")
    inputs = c["inputs"]
    if not isinstance(inputs, list) or len(inputs) < 2:
        raise ValueError("contributions.inputs needs at least 2 inputs: one input has nothing to attribute")
    if not all(isinstance(i, dict) and {"key", "share", "delta"} <= set(i) for i in inputs):
        raise ValueError("every contributions input must be {key, share, delta}")
    keys = [i["key"] for i in inputs]
    if not all(_text(k) for k in keys) or len(set(keys)) != len(keys):
        raise ValueError("contributions input keys must be distinct non-empty strings")
    for i in inputs:
        d = i["delta"]
        if d is None:
            if not _text(i.get("reason")):
                raise ValueError(f"contributions input {i['key']!r} carries delta: null with no reason")
        elif not _number(d):
            raise ValueError(f"contributions input {i['key']!r}: delta must be a finite number, or null with a reason")
    want = _shares([i["delta"] for i in inputs])
    if None in want:
        if c["dominant"] is not None or any(i["share"] is not None for i in inputs):
            raise ValueError("contributions: an unknown or all-zero total makes every share and `dominant` null")
        return
    share_sum = 0.0
    for i, w in zip(inputs, want):
        s = i["share"]
        if not _number(s) or _off(s, w):
            raise ValueError(f"contributions input {i['key']!r}: share must be |delta| / sum of |delta| ({w})")
        share_sum += s
    # Each share can be inside the tolerance while the sum is outside it (board #20995, cause b).
    if _off(share_sum, 1):
        raise ValueError(f"contributions shares sum to {share_sum}, not 1 ± {SHARE_TOL}")
    if c["dominant"] not in [k for k, w in zip(keys, want) if w == max(want)]:
        raise ValueError("contributions.dominant must be the key with the largest |delta|")


def write(path: str, obj: dict) -> None:
    """Atomic write beside the report (`<path>.tmp` then rename), after validating."""
    validate(obj)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, indent=2)
    os.replace(tmp, path)


# ── WITHDRAWING A PUBLISHED VERDICT ─────────────────────────────────────────────────────────────────
# How many superseded verdicts a night keeps beside it. Six judge passes published verdicts over
# 2026-10-04 before its data was in, so a cap of one would have discarded five of the six and left
# exactly the trail that was missing (#3292).
WITHDRAWN_KEEP = 32


def provenance(v: dict) -> dict:
    """The identifying fields of a verdict, for a withdrawal record.

    ⚠️ THE COMMIT LIVES IN `producedBy`, not at the top level — §🧾's own shape. Reading `v["commit"]`
    publishes `null` for every real verdict while passing against a synthetic dict that carries a
    top-level key, which is an unmeasured field presented as measured (§∅). The top-level read stays as
    a fallback for a hand-written or legacy object.

    A `producedBy` that is not an object holds no commit. A prior verdict with a string there raised
    `AttributeError`, and both callers withdraw before they replace, so the new verdict was not written
    (#23724, W2)."""
    produced = v.get("producedBy")
    return {
        "status": v.get("status"),
        "reason": v.get("reason"),
        "at": v.get("at"),
        "commit": (produced.get("commit") if isinstance(produced, dict) else None) or v.get("commit"),
    }


def withdraw(
    verdict_path: str, record_path: str, replacement: dict, *, reason: str, keep: int = WITHDRAWN_KEEP
) -> dict | None:
    """Record the verdict about to be REPLACED, before it is. Returns the entry, or None when there was
    nothing published to withdraw.

    🔴 `os.replace` IS ATOMIC AND LOSSY, and the second property cost a night. Measured on the box
    2026-10-04: six passes (12:30 … 19:37) published verdicts over a night whose data had not arrived,
    the 19:37 UNKNOWN was overwritten by the 04:50 FAIL, and afterwards the night's own artefacts held
    no evidence that any of the six existed — the trail was reconstructible only from the journal, which
    rotates. A verdict is a published claim; withdrawing one is itself a fact, so it is recorded beside
    the night rather than erased.

    APPEND-ONLY and never fatal: a withdrawal that cannot be written must not stop the night getting its
    correct verdict, so the failure is reported in the return value and the replacement proceeds. Losing
    the record of a superseded claim is bad; refusing to publish the true one is worse.

    THE RECORD ON DISK IS NEVER OPENED FOR WRITING. The lines go to `<record>.tmp`, and `os.replace` puts
    that file in place. The record was opened with mode `w` before, which empties it first: a write
    error then removed each earlier withdrawal also, and the entry reported the loss of the new one only
    (#23724, W1). A record that does not read is left as it is.

    THE LINES ARE BYTES. This function judges no earlier line, so it decodes none: a byte that is not
    UTF-8 in the record raised `UnicodeDecodeError`, which is not an `OSError` (#23724, W2). A torn last
    line gets its newline, so the new entry starts on a line of its own.

    This is the ONE copy of the mechanism. `solid_night` had it first (#3292) and the loss audit one
    layer down did not, which is how a published LOSS verdict could vanish under its own re-run."""
    try:
        with open(verdict_path, encoding="utf-8") as fh:
            prior = json.load(fh)
    except (OSError, ValueError):
        return None  # nothing published yet, or unreadable: a first verdict withdraws nothing
    if not isinstance(prior, dict):
        return None
    entry = {
        "withdrawn": provenance(prior),
        "replaced_by": provenance(replacement),
        "reason": reason,
        "at": replacement.get("at"),
    }
    kept: list[bytes] = []
    tmp = record_path + ".tmp"
    try:
        if os.path.exists(record_path):
            with open(record_path, "rb") as fh:
                kept = [ln.rstrip(b"\r\n") + b"\n" for ln in fh if ln.strip()]
        # `json.dumps` writes ASCII only, so the default codec of `encode` gives the same bytes.
        kept.append(json.dumps(entry).encode() + b"\n")
        with open(tmp, "wb") as fh:
            fh.writelines(kept[-keep:])
        os.replace(tmp, record_path)
    except OSError as exc:
        _remove_quietly(tmp)
        entry["recorded"] = False
        entry["record_error"] = str(exc)
        return entry
    entry["recorded"] = True
    return entry


def _remove_quietly(path: str) -> None:
    """Remove a temporary file that a failed write left. An absent file is the usual case."""
    try:
        os.remove(path)
    except OSError:
        pass  # the write already failed and is reported; a temporary file that stays changes no record
