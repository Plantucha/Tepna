# tepna-capture — tests/test_seal.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`tepna-seal/1` — the committed vectors, the twelve plants, and the two readers judged on the SAME bytes.

CAPTURE-NIGHT-SEAL §6: one synthetic night sealed under a committed TEST key pair and TEST card key,
deterministic nonces from the test key only; a byte-identical re-seal asserted; the Python sealer and
the Node reader verified against the same vectors so they cannot diverge unseen; twelve plants, each
red BY NAME; anti-vacuity — the runner asserts each plant was SEEN, and the denominator is published as
an equality (twelve, not ≥ twelve).

The plants are built here by the sealer's own hooks, written to a temp dir, and handed to BOTH readers:
`unseal.unseal` in-process and `tools/verify-seals.mjs` as a child process with `--json`. A plant one
reader refuses and the other accepts is a drift, which is the whole reason the Node twin exists.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools"))

import seal  # noqa: E402
import seal_vectors as V  # noqa: E402
import sealfmt as F  # noqa: E402
import unseal  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE_VERIFIER = os.path.join(os.path.dirname(HERE), "tools", "verify-seals.mjs")
# IS THIS TREE THE REAL `capture-host/`, or a mutation scratch's copy of it? A mutation scratch is a
# FLATTENED repo: the tree sits at `<scratch>/work` and mutmut's transformed copy at `work/mutants`,
# so a path derived repo-relative from `__file__` carries `work` or `mutants` where the checkout says
# `capture-host`. Measured 2026-10-12 on drain batch 9: `unseal._evidence_path` produced
# `mutants/tests/vectors/…`, two tests asserting the checkout's spelling failed, mutmut's run stopped
# at the first failure, and every mutant of the module came back 0 tested. The EXACT spelling is a
# claim about the checkout; the PROPERTY (the path is repo-relative, not a checkout's absolute path)
# holds in both, so the tests below assert the property always and the spelling where it is true.
TREE_IS_REAL = os.path.basename(HERE) == "capture-host"
EXPECTED = json.load(open(os.path.join(V.VECTOR_DIR, "expected.json")))
PIN = EXPECTED["boxKeyFingerprint"]


@pytest.fixture(scope="module")
def key():
    return V.load_test_key()


@pytest.fixture
def night(tmp_path):
    return V.stage_night(str(tmp_path))


def _node(path, *, card_key=V.TEST_CARD_KEY, pin=PIN, known_revision=None):
    node = shutil.which("node")
    if not node:  # pragma: no cover — CI and the rig have node; a dev box might not
        pytest.skip("node is not installed")
    argv = [node, NODE_VERIFIER, path, "--card-key", card_key.hex(), "--pin", pin, "--json"]
    if known_revision is not None:
        argv += ["--known-revision", str(known_revision)]
    r = subprocess.run(argv, capture_output=True, text=True, timeout=60)
    assert r.returncode in (0, 2), r.stderr
    return _flat(json.loads(r.stdout.strip()))


def _python(path, *, card_key=V.TEST_CARD_KEY, pin=PIN, known_revision=None):
    return _flat(unseal.verdict(path, card_key=card_key, pinned_fingerprint=pin, known_revision=known_revision))


def _flat(v):
    """Both readers answer in `tepna.verdict/1`; the assertions below read the object, never prose."""
    assert_valid_verdict(v)
    if v["status"] == "PASS":
        return {
            "ok": True,
            "files": v["result"]["files"],
            "consent": v["result"]["consent"],
            "revision": v["result"]["revision"],
        }
    return {"ok": False, "kind": v["result"]["kind"], "detail": v["reason"]}


VERDICT_JS = os.path.join(os.path.dirname(HERE), "verdict.js")


def validate_verdict(v):
    """`{ok, errors, checked}` from THE contract's own validator, `verdict.js` (VERDICT-CONTRACT §2) —
    never a hand-written copy of its rules, which would drift the day the contract moved."""
    node = shutil.which("node")
    if not node:  # pragma: no cover
        pytest.skip("node is not installed")
    prog = "const V=require(process.argv[1]);const v=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(JSON.stringify(V.validate(v)))"
    r = subprocess.run([node, "-e", prog, VERDICT_JS], input=json.dumps(v), capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout.strip())


def assert_valid_verdict(v):
    out = validate_verdict(v)
    assert out["ok"], (out["errors"], v)
    assert v["gate"] == "verify-seals" and v["scope"] == "internal"
    assert "status enum" in out["checked"] and "population equality" in out["checked"], out["checked"]  # the legs RAN


# ── the committed vector ──────────────────────────────────────────────────────────────────────────
def test_the_committed_vector_is_a_BYTE_IDENTICAL_re_seal_of_the_synthetic_night(night, key, tmp_path):
    """Deterministic nonces and data key from the test card key, RFC 6979 signatures, a fixed-epoch
    sorted zip: the same inputs seal to the same bytes, so a change to the recipe reds here first."""
    out = str(tmp_path / "re.tepna")
    seal.seal_night(night, out, **V.seal_kwargs(key))
    committed = open(os.path.join(V.VECTOR_DIR, EXPECTED["seal"]), "rb").read()
    assert open(out, "rb").read() == committed, (
        "the recipe changed — regenerate the vectors ON PURPOSE or fix the drift"
    )
    assert __import__("hashlib").sha256(committed).hexdigest() == EXPECTED["sha256"]


def test_both_readers_accept_the_committed_vector_and_agree_on_what_is_inside():
    path = os.path.join(V.VECTOR_DIR, EXPECTED["seal"])
    py, js = _python(path), _node(path)
    assert py["ok"] and js["ok"], (py, js)
    assert py["files"] == js["files"] == sorted(EXPECTED["inputs"])
    assert py["consent"] is None and js["consent"] is None, "consent was not asked — null, never 'no'"
    assert py["revision"] == js["revision"] == 1


def test_the_unsealed_bytes_are_the_night_EXACTLY(night):
    r = unseal.unseal(os.path.join(V.VECTOR_DIR, EXPECTED["seal"]), card_key=V.TEST_CARD_KEY, pinned_fingerprint=PIN)
    for name in V.NIGHT_INPUTS:
        assert r["files"][name] == open(os.path.join(night, name), "rb").read(), name
    assert r["bag_info"]["Payload-Oxum"] == "%d.%d" % (EXPECTED["header"]["bytes"], EXPECTED["header"]["files"])
    assert r["bag_info"]["Tepna-Research-Consent"] == "null"


def test_the_clear_header_reads_WITHOUT_a_key():
    h = unseal.read_header(os.path.join(V.VECTOR_DIR, EXPECTED["seal"]))
    assert h == EXPECTED["header"]
    assert h["boxId"] == V.BOX_ID and h["night"] == V.NIGHT and h["consent"] is None


# ── the twelve plants — each red BY NAME, in both readers, and each SEEN ────────────────────────
# Built by tools/seal_vectors.py (PLANTS / build_plant), so the committed plant vectors and this test
# build the SAME bytes; the "unknown signing key" plant signs with the SECOND committed test key.
PLANTS = V.PLANTS


def _build_plant(name, spec, night, key, tmp_path):
    """ONE set of plant bytes for every reader: the sealer-built plants are the COMMITTED vectors under
    plants/ (what the browser reader is judged on too); the reader-side plants are built here from a
    fresh (byte-identical) seal of the same night."""
    if spec.get("sealed"):
        return os.path.join(V.VECTOR_DIR, "plants", "plant-%s.tepna" % V.plant_slug(name))
    return V.build_plant(name, spec, night, key, str(tmp_path / ("plant-%s.tepna" % V.plant_slug(name))))


def test_the_committed_plant_vectors_are_byte_identical_to_a_regeneration(night, key, tmp_path):
    """The sealed plants under vectors/tepna-seal-1/plants/ are what the browser reader is judged on
    (phase C); they must be exactly what the generator writes today, or the three readers drift."""
    index = json.load(open(os.path.join(V.VECTOR_DIR, "plants", "expected.json")))
    sealed = {n for n, s in PLANTS.items() if s.get("sealed")}
    assert set(index) == sealed, (set(index), sealed)
    fresh = V.write_plants(key, str(tmp_path / "plants"))
    for name, rec in index.items():
        committed = open(os.path.join(V.VECTOR_DIR, "plants", rec["file"]), "rb").read()
        regenerated = open(os.path.join(str(tmp_path / "plants"), rec["file"]), "rb").read()
        assert committed == regenerated, (name, "committed plant differs from a regeneration")
        assert rec["sha256"] == fresh[name]["sha256"] == hashlib.sha256(committed).hexdigest(), name
        assert rec["expect"] == PLANTS[name]["expect"], name


def test_the_TWELVE_plants_red_by_name_in_BOTH_readers_and_each_is_SEEN(night, key, tmp_path):
    """The denominator is an EQUALITY: twelve plants enumerated (§6's seven, the consent-agreement plant
    from the #2796 review, and the four Tern sized in #11826), twelve verdicts from each reader, and
    every plant that must refuse DID refuse — a plant that came back `ok` is the vacuous green
    `verify-the-plant-was-seen` records, and reds here by the plant's name."""
    assert len(PLANTS) == 12, "the denominator is twelve, not ≥ twelve"
    seen = {}
    for name, spec in PLANTS.items():
        path = _build_plant(name, spec, night, key, tmp_path)
        ck = spec.get("read_card_key", V.TEST_CARD_KEY)
        kr = spec.get("known_revision")
        py, js = _python(path, card_key=ck, known_revision=kr), _node(path, card_key=ck, known_revision=kr)
        seen[name] = (py, js)
        expect = spec["expect"]
        if expect is None:
            assert py["ok"] and js["ok"], (name, py, js)
            assert py["consent"] is None and js["consent"] is None, (name, "absent consent must read null, never 'no'")
        else:
            assert not py["ok"] and not js["ok"], (name, "a plant was NOT SEEN", py, js)
            assert py["kind"] == expect, (name, py)
            assert js["kind"] == expect, (name, js)
    assert sorted(seen) == sorted(PLANTS), "every enumerated plant produced a verdict"


def test_the_plants_are_DISTINCT_defects_not_one_defect_many_times(night, key, tmp_path):
    """Each plant must red on ITS OWN check — the flipped byte on the stream hash, not on the signature;
    the truncation on the Oxum, not on the manifest — or the taxonomy is decoration.

    Eleven plants refuse and ten kinds name them. The two consent plants share the kind on purpose: the
    kind names the FIELD, and the two branches (a disagreement, a value outside the two tokens) are
    told apart by the detail, which `test_a_consent_value_outside_the_two_tokens` reads."""
    kinds = set()
    for name, spec in PLANTS.items():
        if spec["expect"] is None:
            continue
        path = _build_plant(name, spec, night, key, tmp_path)
        kinds.add(
            _python(
                path, card_key=spec.get("read_card_key", V.TEST_CARD_KEY), known_revision=spec.get("known_revision")
            )["kind"]
        )
    assert kinds == {s["expect"] for s in PLANTS.values() if s["expect"]}, kinds
    assert len(kinds) == 10, kinds
    assert sum(1 for s in PLANTS.values() if s["expect"] == "consent") == 2, "the one deliberate pair"


# ── the framing refusals a plant does not reach ───────────────────────────────────────────────────
def _vector_bytes():
    return bytearray(open(os.path.join(V.VECTOR_DIR, EXPECTED["seal"]), "rb").read())


@pytest.mark.parametrize(
    "mutate,kind",
    [
        (lambda b: b"NOTASEAL" + bytes(b[8:]), "magic"),
        (lambda b: bytes(b[:9]) + bytes([2]) + bytes(b[10:]), "version"),
        (lambda b: bytes(b[: 9 + 1 + 4]) + b"{not json" + bytes(b[9 + 1 + 4 + 9 :]), "header"),
        (lambda b: bytes(b[:-100]), "payload"),
        (lambda b: bytes(b[:40]), "header"),
    ],
)
def test_framing_refusals_are_named(tmp_path, mutate, kind):
    p = str(tmp_path / "x.tepna")
    open(p, "wb").write(mutate(_vector_bytes()))
    assert _python(p)["kind"] == kind
    assert _node(p)["kind"] == kind


def test_a_wrong_format_string_is_a_header_refusal(night, key, tmp_path):
    p = str(tmp_path / "f.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_header=lambda h: {**h, "format": "tepna-seal/9"})
    assert _python(p)["kind"] == "header" and _node(p)["kind"] == "header"


def test_a_non_integer_or_zero_revision_is_a_header_refusal(night, key, tmp_path):
    p = str(tmp_path / "r.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_header=lambda h: {**h, "revision": 0})
    assert _python(p)["kind"] == "header" and _node(p)["kind"] == "header"
    assert _python(p)["detail"] == "header: revision is 0, not a positive integer"


def test_a_missing_card_recipient_is_a_header_refusal(night, key, tmp_path):
    p = str(tmp_path / "n.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_header=lambda h: {**h, "recipients": []})
    assert _python(p)["kind"] == "header" and _node(p)["kind"] == "header"


def test_a_signature_of_the_wrong_length_is_named(tmp_path):
    b = _vector_bytes()
    n = 9 + 1
    hlen = int.from_bytes(b[n : n + 4], "big")
    p = n + 4 + hlen
    b[p : p + 2] = (63).to_bytes(2, "big")
    f = str(tmp_path / "s.tepna")
    open(f, "wb").write(bytes(b))
    assert _python(f)["kind"] == "signature" and _node(f)["kind"] == "signature"


def test_a_tampered_tag_file_reds_on_the_TAG_manifest(night, key, tmp_path):
    def m(bag):
        bag["bag-info.txt"] = bag["bag-info.txt"] + b"a tampered line with no colon\n"
        return bag

    p = str(tmp_path / "t.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_bag=m)
    assert _python(p)["kind"] == "manifest:bag-info.txt" and _node(p)["kind"] == "manifest:bag-info.txt"


def test_a_manifest_naming_a_file_the_bag_lacks_is_named(night, key, tmp_path):
    def m(bag):
        bag["manifest-sha256.txt"] += b"0" * 64 + b"  data/ghost.txt\n"
        # keep the tag manifest honest so the failure is the DATA manifest's
        import hashlib

        lines = [
            l for l in bag["tagmanifest-sha256.txt"].decode().splitlines() if not l.endswith("manifest-sha256.txt")
        ]
        lines.append("%s  manifest-sha256.txt" % hashlib.sha256(bag["manifest-sha256.txt"]).hexdigest())
        bag["tagmanifest-sha256.txt"] = ("\n".join(lines) + "\n").encode()
        return bag

    p = str(tmp_path / "g.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_bag=m)
    assert _python(p)["kind"] == "manifest:data/ghost.txt" and _node(p)["kind"] == "manifest:data/ghost.txt"


def test_consent_values_round_trip_and_anything_else_is_refused_at_seal_time(night, key, tmp_path):
    for c in ("yes", "no", None):
        p = str(tmp_path / ("c-%s.tepna" % c))
        seal.seal_night(night, p, **V.seal_kwargs(key, consent=c))
        assert _python(p)["consent"] == c and _node(p)["consent"] == c
    with pytest.raises(seal.SealError):
        seal.seal_night(night, str(tmp_path / "bad.tepna"), **V.seal_kwargs(key, consent="maybe"))


def test_an_empty_night_and_a_bad_card_key_length_refuse_at_seal_time(tmp_path, key):
    os.makedirs(tmp_path / "empty")
    with pytest.raises(seal.SealError):
        seal.seal_night(str(tmp_path / "empty"), str(tmp_path / "e.tepna"), **V.seal_kwargs(key))
    with pytest.raises(seal.SealError):
        seal.seal_night(str(tmp_path / "empty"), str(tmp_path / "e.tepna"), **V.seal_kwargs(key, card_key=b"short"))


def test_the_write_is_ATOMIC(night, key, tmp_path):
    """A sync client watching outbox/ must never see a half-written seal: temp + rename, and no `.part`
    left behind on success."""
    out = str(tmp_path / "a.tepna")
    seal.seal_night(night, out, **V.seal_kwargs(key))
    assert os.path.exists(out) and not os.path.exists(out + ".part")


def test_production_material_is_RANDOM_not_derived(night, key, tmp_path):
    """Without `deterministic_from`, two seals of the same night differ (nonce and data key from the
    rng) — the determinism is a test property and must not leak into a box."""
    calls = []

    def rng(n):
        calls.append(n)
        return bytes([len(calls)]) * n

    kw = V.seal_kwargs(key)
    kw.pop("deterministic_from")
    a = str(tmp_path / "a.tepna")
    b = str(tmp_path / "b.tepna")
    seal.seal_night(night, a, rng=rng, **kw)
    seal.seal_night(night, b, rng=rng, **kw)
    assert calls == [F.GCM_NONCE_BYTES, F.DATA_KEY_BYTES] * 2
    assert open(a, "rb").read() != open(b, "rb").read()


# ── the card code ─────────────────────────────────────────────────────────────────────────────────
def test_card_code_is_26_crockford_symbols_in_groups_and_round_trips():
    code = F.card_code_encode(V.TEST_CARD_KEY)
    assert len(code.replace("-", "")) == 26 and code.count("-") == 6
    assert F.card_code_decode(code) == V.TEST_CARD_KEY
    assert F.card_code_decode(code.lower().replace("0", "o").replace("1", "l")) == V.TEST_CARD_KEY, (
        "Crockford's ambiguous letters are forgiven"
    )
    assert open(os.path.join(V.VECTOR_DIR, "test-card-key.txt")).read().strip().endswith(code)


@pytest.mark.parametrize("bad", ["ABCD", "U" * 26, "0" * 25 + "1"])
def test_card_code_refuses_the_wrong_length_alphabet_or_padding(bad):
    with pytest.raises(ValueError):
        F.card_code_decode(bad)


def test_card_code_refuses_a_key_of_the_wrong_length():
    with pytest.raises(ValueError):
        F.card_code_encode(b"\x00" * 15)


# ── the verdict object itself ─────────────────────────────────────────────────────────────────────
def test_a_file_that_cannot_be_read_is_NOT_RUN_in_both_readers_with_the_population_saying_so(tmp_path):
    """NOT_RUN is not FAIL and not PASS: nothing was examined, and `population.checked` is 0 so a naive
    reader cannot count it as green."""
    missing = str(tmp_path / "absent.tepna")
    py = unseal.verdict(missing, card_key=V.TEST_CARD_KEY, pinned_fingerprint=PIN)
    assert_valid_verdict(py)
    assert (
        py["status"] == "NOT_RUN"
        and py["population"] == {"checked": 0, "eligible": 1, "excluded": 1}
        and py["result"] is None
    )
    node = shutil.which("node")
    if not node:  # pragma: no cover
        pytest.skip("node is not installed")
    r = subprocess.run(
        [node, NODE_VERIFIER, missing, "--card-key", V.TEST_CARD_KEY.hex(), "--pin", PIN, "--json"],
        capture_output=True,
        text=True,
        timeout=60,
    )
    js = json.loads(r.stdout.strip())
    assert_valid_verdict(js)
    assert r.returncode == 2 and js["status"] == "NOT_RUN" and js["population"]["checked"] == 0


def test_the_vector_selftest_emits_a_PASS_verdict_on_stdout_and_prose_on_stderr():
    node = shutil.which("node")
    if not node:  # pragma: no cover
        pytest.skip("node is not installed")
    r = subprocess.run([node, NODE_VERIFIER, "--vectors"], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    v = json.loads(r.stdout.strip())
    assert_valid_verdict(v)
    assert v["status"] == "PASS" and "ok" in r.stderr, "the object is the API; the prose is for a human"


def test_the_NODE_verifier_also_says_why_its_commit_is_null(tmp_path):
    """The node-side parity of the test below, and the exact case that broke 22 tests in a scratch.

    `verify-seals.mjs` runs `git rev-parse --short HEAD` in ITS OWN directory, so inside a mutation
    scratch — a copied tree with no `.git` — the commit is null. Before this was fixed the tool
    emitted a bare null and its own validator refused the object:

        verify-seals produced an invalid verdict: producedBy.commit is null without
        producedBy.commitReason (∅: say why)

    The comment above `commitShort()` had called that reason "implicit". **An implicit reason is not
    a stated reason** — knowing why is not recording why, which is §∅'s in-band/out-of-band argument
    applied to a justification rather than to a value.

    ⚠️ The reason string is deliberately NOT `verdict.NO_GIT_REASON`: that names `build_id.probe`,
    the Python probe, which this tool never runs. Each producer says why ITS OWN attempt failed."""
    node = shutil.which("node")
    if not node:  # pragma: no cover
        pytest.skip("node is not installed")
    # HERE is capture-host/ (NODE_VERIFIER above joins dirname(HERE) with tools/), so ONE dirname
    # reaches the repo root. I wrote two and it failed — a path-anchor slip inside a test about a
    # path-anchor defect, caught by the run rather than by rereading it.
    root = os.path.dirname(HERE)  # the repo root, which HAS a .git
    away = tmp_path / "nogit"  # a copy that does not
    (away / "tools").mkdir(parents=True)
    shutil.copy(os.path.join(root, "tools", "verify-seals.mjs"), away / "tools" / "verify-seals.mjs")
    shutil.copy(os.path.join(root, "verdict.js"), away / "verdict.js")
    # This copy list IS the tool's import closure, and #3797 grew the closure without growing the
    # list: `verify-seals.mjs` gained `./argv-guard.mjs`, the scratch went on holding two files, and
    # the tool died with ERR_MODULE_NOT_FOUND where this test expects a verdict — on every PR that
    # left capture-host/ alone, because the relevance filter skips this suite for a `tools/**` diff.
    # The list stays explicit and the ASSERTION below reads the real closure beside it, so the next
    # import reds here under its own name instead of as a resolve trace in a CI log.
    # The name is spelled as a LITERAL here on purpose. `mutation_diff.root_reads` stages a root file
    # into the mutation scratch only when some test names it as a string literal, so a path assembled
    # from the import string would be invisible to that census and this copy would then raise
    # FileNotFoundError inside the scratch — the 0-tested failure that function exists to prevent.
    shutil.copy(os.path.join(root, "tools", "argv-guard.mjs"), away / "tools" / "argv-guard.mjs")
    with open(NODE_VERIFIER, encoding="utf-8") as fh:
        closure = sorted(set(re.findall(r"""^import .* from ['"]\./([^'"]+)['"]""", fh.read(), re.M)))
    assert closure == ["argv-guard.mjs"], f"verify-seals.mjs's relative imports moved: {closure}"
    shutil.copytree(V.VECTOR_DIR, away / "capture-host" / "tests" / "vectors" / os.path.basename(V.VECTOR_DIR))
    assert not (away / ".git").exists(), "the point of this fixture is that git cannot be read here"
    r = subprocess.run(
        [node, str(away / "tools" / "verify-seals.mjs"), "--vectors"], capture_output=True, text=True, timeout=60
    )
    assert r.returncode == 0, r.stderr  # pre-fix this THREW instead of emitting
    v = json.loads(r.stdout.strip())
    assert_valid_verdict(v)
    assert v["producedBy"]["commit"] is None, v["producedBy"]
    assert v["producedBy"]["commitReason"], "a null commit without a reason is the defect"
    assert "git rev-parse" in v["producedBy"]["commitReason"], v["producedBy"]["commitReason"]


def test_the_commit_field_is_null_outside_a_git_tree_not_a_guess(monkeypatch):
    """Since wave 2 the object is built by `verdict.make`, so the commit comes from `verdict.commit_sha`
    and a null carries `commitReason` (verdict.js refuses a bare null)."""
    import verdict as VD

    monkeypatch.setattr(VD, "commit_sha", lambda: None)
    v = unseal.verdict(os.path.join(V.VECTOR_DIR, EXPECTED["seal"]), card_key=V.TEST_CARD_KEY, pinned_fingerprint=PIN)
    assert_valid_verdict(v)
    assert v["producedBy"]["commit"] is None and v["producedBy"]["commitReason"] == VD.NO_GIT_REASON


def _in_tree(evidence):
    """Each evidence path without its first segment — the tree's own name, which a scratch renames."""
    return [e.split("/", 1)[1] for e in evidence]


def _comparable(v):
    """A verdict without the run's own provenance, and in a scratch without the tree's name either."""
    out = {k: x for k, x in v.items() if k not in ("at", "producedBy")}
    if not TREE_IS_REAL:
        out["evidence"] = _in_tree(out["evidence"])
    return out


def test_the_committed_verdict_sample_is_the_live_object_modulo_provenance():
    """`tools/verdict-adoption.json` reads `verdict-sample.json` as a FILE, because the static CI runner's
    python3 has no `cryptography` and cannot run this reader. A committed object is a claim unless
    something holds it equal to the builder: this does, on every field but the run's own provenance
    (`at`, `producedBy`). Regenerate: `python3 capture-host/unseal.py --verdict-sample > <file>`."""
    with open(os.path.join(V.VECTOR_DIR, "verdict-sample.json"), encoding="utf-8") as fh:
        committed = json.load(fh)
    assert_valid_verdict(committed)
    live = unseal.verdict_sample()
    assert _comparable(committed) == _comparable(live), (
        "the committed sample drifted from the reader — regenerate it ON PURPOSE"
    )


def test_evidence_never_carries_a_checkout_s_absolute_path():
    """The plant behind #2815's first red: the committed sample named this worktree's /home/… path and
    every other checkout read it as drift. A file under the repo is named repo-relative; one outside it
    (a real sealed night under /srv) keeps the path it was given."""
    v = unseal.verdict_sample()
    assert not any(e.startswith(os.sep) for e in v["evidence"]), v["evidence"]
    expected = ["capture-host/unseal.py", "capture-host/tests/vectors/tepna-seal-1/TESTBOX0-2026-09-20.tepna"]
    if TREE_IS_REAL:
        assert v["evidence"] == expected
    else:
        # A scratch names the tree `work` or `mutants`. The first segment is the tree's own name, and
        # the rest is what the relativisation produced — which is the behaviour under test.
        assert _in_tree(v["evidence"]) == _in_tree(expected), v["evidence"]
    assert unseal._evidence_path("/srv/tepna/sealed/BOX-2026-09-20.tepna") == "/srv/tepna/sealed/BOX-2026-09-20.tepna"
    with open(os.path.join(V.VECTOR_DIR, "verdict-sample.json"), encoding="utf-8") as fh:
        assert not any(e.startswith(os.sep) for e in json.load(fh)["evidence"]), (
            "the committed sample carries a checkout path"
        )


def test_the_verdict_sample_is_the_committed_vector_judged_PASS_and_needs_no_corpus():
    """`--verdict-sample` is what `tools/verdict-adoption.json` names for this producer: the committed
    vector under the committed test card key and fingerprint — PASS, with the three synthetic files."""
    v = unseal.verdict_sample()
    assert_valid_verdict(v)
    assert v["status"] == "PASS" and v["result"]["files"] == sorted(V.NIGHT_INPUTS)
    assert v["scope"] == "internal" and v["population"] == {"checked": 1, "eligible": 1, "excluded": 0}


# ── the refusals a plant cannot reach without the box's key — re-signed by the TEST key ─────────
def _reframe(header_bytes, payload, key):
    """A seal with the given header and payload, SIGNED by `key` — so a deliberately bad payload
    passes the signature and reaches the check under test."""
    import hashlib
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import Prehashed, decode_dss_signature

    digest = hashlib.sha256(header_bytes + hashlib.sha256(payload).digest()).digest()
    r, s = decode_dss_signature(key.sign(digest, ec.ECDSA(Prehashed(hashes.SHA256()), deterministic_signing=True)))
    sig = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    return (
        F.MAGIC
        + bytes([F.VERSION])
        + len(header_bytes).to_bytes(4, "big")
        + header_bytes
        + len(sig).to_bytes(2, "big")
        + sig
        + len(payload).to_bytes(8, "big")
        + payload
    )


def _parts():
    b = _vector_bytes()
    n = 10
    hlen = int.from_bytes(b[n : n + 4], "big")
    hb = bytes(b[n + 4 : n + 4 + hlen])
    p = n + 4 + hlen + 2 + 64
    plen = int.from_bytes(b[p : p + 8], "big")
    return hb, bytes(b[p + 8 : p + 8 + plen])


def test_a_payload_whose_GCM_tag_fails_under_a_VALID_signature_is_named_payload(key, tmp_path):
    hb, payload = _parts()
    bad = bytearray(payload)
    bad[-1] ^= 0x01
    f = str(tmp_path / "gcm.tepna")
    open(f, "wb").write(_reframe(hb, bytes(bad), key))
    assert _python(f)["kind"] == "payload" and _node(f)["kind"] == "payload"
    assert _python(f)["detail"] == "payload: AES-GCM tag does not verify"


def _encrypt_as_the_sealer(plain, header_bytes):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    nonce, data_key = seal._derive_test_material(V.TEST_CARD_KEY)
    return nonce + AESGCM(data_key).encrypt(nonce, plain, header_bytes)


def test_a_decrypted_payload_that_is_not_a_zip_is_named_zip(key, tmp_path):
    hb, _ = _parts()
    f = str(tmp_path / "nz.tepna")
    open(f, "wb").write(_reframe(hb, _encrypt_as_the_sealer(b"not a zip at all", hb), key))
    assert _python(f)["kind"] == "zip" and _node(f)["kind"] == "zip"
    assert _python(f)["detail"].startswith("zip: payload is not the sealer's zip: BadZipFile(")


@pytest.mark.parametrize("drop", ["bag-info.txt", "tagmanifest-sha256.txt"])
def test_a_bag_missing_a_tag_file_is_named_zip(night, key, tmp_path, drop):
    def m(bag):
        del bag[drop]
        return bag

    p = str(tmp_path / "d.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_bag=m)
    assert _python(p)["kind"] == "zip" and _node(p)["kind"] == "zip"


def test_a_manifest_with_an_unparseable_line_is_named_zip_and_a_blank_line_is_ignored(night, key, tmp_path):
    def m(bag):
        bag["tagmanifest-sha256.txt"] = b"\n" + bag["tagmanifest-sha256.txt"] + b"garbage-without-two-spaces\n"
        return bag

    p = str(tmp_path / "u.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_bag=m)
    assert _python(p)["kind"] == "zip" and _node(p)["kind"] == "zip"


def test_a_bag_info_that_is_not_utf8_is_named_zip(night, key, tmp_path):
    def m(bag):
        bag["bag-info.txt"] = b"\xff\xfe not text"
        return bag

    p = str(tmp_path / "b.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_bag=m)
    assert _python(p)["kind"] == "zip" and _node(p)["kind"] == "zip"


def test_a_boxKey_that_hashes_to_the_pin_but_is_not_a_point_is_a_header_refusal(night, key, tmp_path):
    """The fingerprint check passes by construction (the reader pins whatever the card says); the key
    still has to BE a P-256 point before anything is verified with it."""
    import base64

    garbage = b"\x04" + b"\x00" * 64

    def m(h):
        return {**h, "boxKey": base64.b64encode(garbage).decode(), "boxKeyFingerprint": F.fingerprint(garbage)}

    p = str(tmp_path / "k.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_header=m)
    pin = F.fingerprint(garbage)
    assert _python(p, pin=pin)["kind"] == "header" and _node(p, pin=pin)["kind"] == "header"


def test_an_unknown_refusal_kind_is_a_programming_error_not_a_verdict():
    with pytest.raises(ValueError):
        unseal.SealRefused("sparkly", "no such kind")


def test_a_symlink_in_the_night_dir_is_not_sealed(night, key, tmp_path):
    """The bag holds the night's files AS THE BOX WROTE THEM; a link is not a file the box wrote."""
    os.symlink(os.path.join(night, V.NIGHT_INPUTS[0]), os.path.join(night, "link.txt"))
    p = str(tmp_path / "l.tepna")
    h = seal.seal_night(night, p, **V.seal_kwargs(key))
    assert h["files"] == 3 and "link.txt" not in _python(p)["files"]


# ── the generator reproduces the committed vectors, and mints fresh test material when asked ─────
def test_the_generator_REPRODUCES_the_committed_vectors_byte_for_byte(tmp_path, monkeypatch):
    """`tools/seal_vectors.py` run into a scratch directory with the committed test key must produce the
    committed seal exactly — the generator is the vectors' provenance, not a one-time act."""
    out = tmp_path / "vec"
    out.mkdir()
    shutil.copy(os.path.join(V.VECTOR_DIR, "test-signing-key.pem"), out / "test-signing-key.pem")
    shutil.copy(
        os.path.join(V.VECTOR_DIR, V.OTHER_KEY_PEM), out / V.OTHER_KEY_PEM
    )  # both committed keys ⇒ plants reproduce too
    monkeypatch.setattr(V, "VECTOR_DIR", str(out))
    assert V.main(["--write"]) == 0
    committed = os.path.join(
        HERE, "tests", "vectors", "tepna-seal-1", EXPECTED["seal"]
    )  # not V.VECTOR_DIR: that is patched
    assert (out / EXPECTED["seal"]).read_bytes() == open(committed, "rb").read()
    for rec in json.load(
        open(os.path.join(HERE, "tests", "vectors", "tepna-seal-1", "plants", "expected.json"))
    ).values():
        assert (out / "plants" / rec["file"]).read_bytes() == open(
            os.path.join(HERE, "tests", "vectors", "tepna-seal-1", "plants", rec["file"]), "rb"
        ).read(), rec["file"]
    exp = json.load(open(out / "expected.json"))
    assert exp["sha256"] == EXPECTED["sha256"] and exp["header"] == EXPECTED["header"]
    assert (out / "test-card-key.txt").read_text().strip().endswith(F.card_code_encode(V.TEST_CARD_KEY))


def test_the_generator_mints_a_key_pair_when_none_is_committed(tmp_path, monkeypatch):
    out = tmp_path / "fresh"
    monkeypatch.setattr(V, "VECTOR_DIR", str(out))
    assert V.main(["--write"]) == 0
    assert (out / "test-signing-key.pem").exists() and (out / EXPECTED["seal"]).exists()
    exp = json.load(open(out / "expected.json"))
    assert exp["boxKeyFingerprint"] != PIN, "a fresh key pair is a different box"
    r = unseal.unseal(
        str(out / EXPECTED["seal"]), card_key=V.TEST_CARD_KEY, pinned_fingerprint=exp["boxKeyFingerprint"]
    )
    assert sorted(r["files"]) == sorted(V.NIGHT_INPUTS)


def test_the_validator_REFUSES_a_pass_over_nothing_and_a_broken_denominator():
    """The §1 rules are exercised, not just the enum: `PASS` with `checked: 0` is the examined-nothing
    shape and is invalid by schema; `checked + excluded` must EQUAL `eligible`; a non-PASS with no
    reason is an adjective, not a verdict."""
    good = unseal.verdict(
        os.path.join(V.VECTOR_DIR, EXPECTED["seal"]), card_key=V.TEST_CARD_KEY, pinned_fingerprint=PIN
    )
    assert_valid_verdict(good)
    for mutate in (
        lambda v: v["population"].update(checked=0, excluded=1),  # PASS over nothing
        lambda v: v["population"].update(checked=2),  # 2 + 0 != 1
        lambda v: v.update(status="FAIL", reason=None),  # a verdict without a why
        lambda v: v.update(status="NOT_APPLICABLE", reason=""),  # empty is not a reason
        lambda v: v.update(status="OK"),  # an eighth status
        lambda v: v.update(evidence=[]),  # PASS with nothing to open
    ):
        v = json.loads(json.dumps(good))
        mutate(v)
        out = validate_verdict(v)
        assert not out["ok"], (mutate, v)


def test_a_reader_CRASH_is_an_UNKNOWN_verdict_not_an_exception(monkeypatch, tmp_path):
    """A crash is not a verdict. Both readers turn a non-refusal exception into UNKNOWN with the error as
    the reason, so a consumer never mistakes a stack trace for green — or for red."""
    path = os.path.join(V.VECTOR_DIR, EXPECTED["seal"])
    monkeypatch.setattr(unseal, "_split", lambda blob: (_ for _ in ()).throw(RuntimeError("boom")))
    v = unseal.verdict(path, card_key=V.TEST_CARD_KEY, pinned_fingerprint=PIN)
    assert_valid_verdict(v)
    assert v["status"] == "UNKNOWN" and "boom" in v["reason"] and v["result"] is None
    # the Node reader, through its exported `judge` with a key WebCrypto's importKey rejects outright
    # (a TypeError, not a SealRefused) — a first draft used a 2-byte card key, which HKDF accepts and
    # AES-KW then refuses by name: a FAIL, not a crash. The trigger has to be outside the vocabulary.
    node = shutil.which("node")
    if not node:  # pragma: no cover
        pytest.skip("node is not installed")
    # argv[1] is a placeholder: the module runs its CLI when argv[1] is its own path, and this must
    # import it as a library
    prog = (
        "import(process.argv[2]).then(m => m.judge(process.argv[3], {cardKey: undefined, pinnedFingerprint: process.argv[4]}))"
        ".then(v => console.log(JSON.stringify(v)))"
    )
    r = subprocess.run(
        [node, "--input-type=module", "-e", prog, "-", NODE_VERIFIER, path, PIN],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert r.returncode == 0, r.stderr
    js = json.loads(r.stdout.strip())
    assert_valid_verdict(js)
    assert js["status"] == "UNKNOWN" and "reader failed" in js["reason"] and js["result"] is None


def test_the_consent_plant_is_symmetric_a_bag_that_disagrees_with_a_null_header_is_refused_too(night, key, tmp_path):
    def m(bag):
        bag["bag-info.txt"] = bag["bag-info.txt"].replace(
            b"Tepna-Research-Consent: null", b"Tepna-Research-Consent: no"
        )
        import hashlib

        lines = [l for l in bag["tagmanifest-sha256.txt"].decode().splitlines() if not l.endswith("bag-info.txt")]
        lines.append("%s  bag-info.txt" % hashlib.sha256(bag["bag-info.txt"]).hexdigest())
        bag["tagmanifest-sha256.txt"] = ("\n".join(sorted(lines)) + "\n").encode()
        return bag

    p = str(tmp_path / "cd.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_bag=m)
    assert _python(p)["kind"] == "consent" and _node(p)["kind"] == "consent"
    assert _python(p)["detail"] == "consent: clear header says None but bag-info.txt says 'no'"


# ── the four defects Tern sized in #11826 — the MECHANISM, not only the kind ───────────────────────
def _base_bag(night):
    """The plant hooks take the sealer's own bag, so a test reads what a hook changed without crypto."""
    return seal.build_bag(night, box_id=V.BOX_ID, night=V.NIGHT, consent=None, revision=1, bagging_date="2026-09-21")


def _hashes_agree(bag, manifest_name):
    """Every line of one manifest, held against the bag's own bytes."""
    for name, want in unseal._manifest_paths(bag, manifest_name).items():
        assert hashlib.sha256(bag[name]).hexdigest() == want, (manifest_name, name)


def test_the_unlisted_stream_plant_hides_a_FLIPPED_BYTE_from_every_manifest_line(night):
    """The defect is the OMISSION, not the flip. Every line the manifest still carries hashes correctly
    and so does every tag file, so a reader that walks the manifest prints ok over a stream it never
    read. The flipped byte keeps the SIZE, so the Oxum arithmetic passes too."""
    base = _base_bag(night)
    bag = V._unlist_one_stream_and_flip_a_byte(_base_bag(night))
    want = unseal._manifest_paths(bag, "manifest-sha256.txt")
    assert V.UNLISTED_STREAM not in want, "the plant must omit the line"
    assert V.UNLISTED_STREAM in bag, "the stream itself stays in data/"
    assert bag[V.UNLISTED_STREAM] != base[V.UNLISTED_STREAM], "one byte moved"
    assert len(bag[V.UNLISTED_STREAM]) == len(base[V.UNLISTED_STREAM]), "the size holds, so Oxum passes"
    _hashes_agree(bag, "manifest-sha256.txt")
    _hashes_agree(bag, "tagmanifest-sha256.txt")


def test_the_empty_bag_plant_SATISFIES_the_oxum_arithmetic_and_still_refuses(night, key, tmp_path):
    """ "0.0" equals "0.0", so the completeness test the format asks for passes over a bag that holds no
    stream. Both readers must name `payload`, because a seal that opened no stream verified nothing."""
    bag = V._drop_every_stream(_base_bag(night))
    assert not [k for k in bag if k.startswith("data/")], "no stream is left"
    assert unseal._bag_info(bag)["Payload-Oxum"] == "0.0", "the Oxum agrees with the empty payload"
    _hashes_agree(bag, "tagmanifest-sha256.txt")
    path = _build_plant("bag holds no stream", PLANTS["bag holds no stream"], night, key, tmp_path)
    py, js = _python(path), _node(path)
    assert py["kind"] == "payload" and js["kind"] == "payload", (py, js)
    assert "no stream" in py["detail"] and "no stream" in js["detail"], (py, js)


def test_the_tagmanifest_plant_leaves_every_OTHER_tag_hash_correct(night, key, tmp_path):
    """A tagmanifest that omits `manifest-sha256.txt` leaves the manifest unhashed, and a reader walking
    the tagmanifest's own keys checks everything it lists. Both readers name the file they wanted."""
    bag = V._untag_the_manifest(_base_bag(night))
    tags = unseal._manifest_paths(bag, "tagmanifest-sha256.txt")
    assert "manifest-sha256.txt" not in tags, "the plant must omit the line"
    assert "bag-info.txt" in tags and "bagit.txt" in tags, "the other tag files stay listed"
    _hashes_agree(bag, "tagmanifest-sha256.txt")
    _hashes_agree(bag, "manifest-sha256.txt")
    path = _build_plant(
        "tagmanifest omits the manifest", PLANTS["tagmanifest omits the manifest"], night, key, tmp_path
    )
    py, js = _python(path), _node(path)
    assert py["kind"] == "manifest" and js["kind"] == "manifest", (py, js)
    assert "manifest-sha256.txt" in py["detail"] and "manifest-sha256.txt" in js["detail"], (py, js)


def test_a_consent_value_outside_the_two_tokens_refuses_and_names_WHICH_side_said_it(night, key, tmp_path):
    """`maybe` is an answer and it is no token. A reader that folded every non-token value to null let
    two different non-token answers mirror each other and read as "not asked". Both readers refuse on
    either side, and the detail names the side and the value."""

    def m(bag):
        bag["bag-info.txt"] = bag["bag-info.txt"].replace(
            b"Tepna-Research-Consent: null", b"Tepna-Research-Consent: maybe"
        )
        return V._retag(bag)

    inbag = str(tmp_path / "consent-in-the-bag.tepna")
    V.build_plant("bag-info consent outside the tokens", dict(mutate_bag=m), night, key, inbag)
    for r in (_python(inbag), _node(inbag)):
        assert r["kind"] == "consent", r
        assert "bag-info.txt" in r["detail"] and "maybe" in r["detail"], r
    hdr = _build_plant("consent outside the two tokens", PLANTS["consent outside the two tokens"], night, key, tmp_path)
    for r in (_python(hdr), _node(hdr)):
        assert r["kind"] == "consent", r
        assert "the clear header" in r["detail"] and "YES" in r["detail"], r


def test_the_bag_info_literal_null_reads_as_an_ABSENCE_not_as_a_non_token_value():
    """`bag-info.txt` spells "not asked" as the literal `null` (§∅ applies to consent), so the token
    reader maps it back. A reader that refused every non-token value would refuse every unasked night,
    which is the committed vector."""
    assert unseal._consent("null", "bag-info.txt") is None
    assert unseal._consent(None, "the clear header") is None
    assert unseal._consent("yes", "the clear header") == "yes"
    assert unseal._consent("no", "bag-info.txt") == "no"
    v = _python(os.path.join(V.VECTOR_DIR, EXPECTED["seal"]))
    assert v["ok"] and v["consent"] is None, v


# ── THE SEALER DOES NOT HOLD THE NIGHT (residue 2026-09-22-seal-bags-the-whole-night-in-memory) ────
# `build_bag` returns every file's bytes in a dict, so sealing cost the night plus three copies of the
# zip. Measured on vigil 2026-09-22 against the real 2026-09-12 night (2067 MB): peak **3475 MB**,
# 1.68x the night, in a child the daemon spawns while it holds every BLE link. Streaming the same
# entries one file at a time and writing the payload without concatenating it: **1057 MB**, 0.51x,
# same 95 s, and the sealed file's SHA-256 is the SAME on both implementations.
#
# These two tests are what make that safe: the zip must be byte-identical to the bag's, and the peak
# must stay small enough that the old reader FAILS the bound. A bound the previous implementation
# would also pass measures nothing.


def _tree(root, sizes=(3000, 40000, 17)):
    """A night of CAPTURE-SHAPED rows, which matters for the memory bound below: the cost of the bag
    is the night, the cost of everything after it is the ZIP, so a fixture of incompressible noise
    makes the two readers look alike. Measured — with random bytes the old reader traces 1.1x the
    night and the new one 0.5x (no separation at any bound worth writing); with these rows, 1.69x and
    0.94x, and the 1.69 is the same ratio the real 2067 MB night gives."""
    os.makedirs(os.path.join(root, "sub"), exist_ok=True)
    names = ["a_PPG.txt", "sub/b_ECG.txt", "z.json"]
    for name, n in zip(names, sizes):
        out = bytearray()
        i = 0
        while len(out) < n:
            out += b"%d;%d;%d;%d;0\n" % (i * 8, i * 8000000, 100 + i % 37, 120 + i % 11)
            i += 1
        with open(os.path.join(root, name), "wb") as fh:
            fh.write(bytes(out[:n]))
    return names


ZIP_KW = dict(
    box_id="B1",
    night="2026-09-12",
    consent=None,
    revision=2,
    bagging_date="2026-09-22",
    extra_info={"Tepna-Capture-Host-Sha": "0000000"},
)


def test_zip_night_bytes_is_the_same_zip_as_the_bag(tmp_path):
    """The licence for the streaming path: identical bytes, not merely an equivalent bag."""
    d = str(tmp_path / "night")
    os.makedirs(d)
    _tree(d)
    for consent in (None, "yes", "no"):
        kw = dict(ZIP_KW, consent=consent)
        want = seal.bag_zip_bytes(seal.build_bag(d, **kw))
        got, n_files, n_bytes = seal.zip_night_bytes(d, **kw)
        assert got == want, f"the streamed zip differs from the bag's for consent={consent!r}"
        assert n_files == 3 and n_bytes == 3000 + 40000 + 17
    # …and BOTH refuse the same empty night, rather than sealing nothing. Asserted on both readers
    # on purpose: `seal_night` no longer reaches `build_bag` on the production path, so its own
    # refusal would otherwise lose its last caller and stop being exercised at all.
    empty = str(tmp_path / "empty")
    os.makedirs(empty)
    for call in (lambda: seal.zip_night_bytes(empty, **ZIP_KW), lambda: seal.build_bag(empty, **ZIP_KW)):
        with pytest.raises(seal.SealError) as e:
            call()
        assert "holds no files" in str(e.value)


def test_a_file_that_MOVES_under_the_sealer_is_refused_not_sealed(tmp_path, monkeypatch):
    """`bag-info.txt` sorts before `data/`, so the Oxum is counted from `stat` before a byte is read.
    A night still being written would make that count a lie; the streamer verifies each file against
    the size it counted and raises. `build_bag` cannot see this case at all — it reports what it read."""
    d = str(tmp_path / "night")
    os.makedirs(d)
    _tree(d)
    real_getsize = os.path.getsize
    monkeypatch.setattr(
        seal.os.path, "getsize", lambda p: real_getsize(p) + 1 if p.endswith("z.json") else real_getsize(p)
    )
    with pytest.raises(seal.SealError) as e:
        seal.zip_night_bytes(d, **ZIP_KW)
    assert "changed size under the sealer" in str(e.value) and "z.json" in str(e.value)


def test_sealing_does_not_hold_the_night_in_memory(tmp_path, key):
    """The bound, with the separation MEASURED rather than assumed.

    ⚠️ 1.25x THE NIGHT IS NOT A ROUND NUMBER, IT IS A SEPARATION. On this fixture the streaming
    sealer traces **0.94x** the night at its peak and `origin/main`'s bag reader **1.69x**, so this
    assertion fails there and passes here; on vigil's real 2067 MB night the same pair is 1057 MB and
    3475 MB (0.51x / 1.68x — the old ratio reproduces exactly). Before relaxing this threshold,
    re-measure BOTH readers on the same fixture and keep the gap, or the test stops being able to
    tell them apart and goes on reporting green about a sealer it never examined.

    ⚠️ And keep the fixture COMPRESSIBLE. The first version of this test used random bytes, where the
    two readers trace 1.1x and 0.5x — no bound separates them, and the one I had written (2.5x) passed
    on BOTH. The fixture is part of the instrument.
    """
    import tracemalloc

    d = str(tmp_path / "night")
    os.makedirs(d)
    sizes = (8_000_000, 12_000_000, 4_000_000)
    _tree(d, sizes=sizes)
    night_bytes = sum(sizes)
    out = str(tmp_path / "sealed.tepna")
    tracemalloc.start()
    seal.seal_night(d, out, **V.seal_kwargs(key, night="2026-09-12"))
    _cur, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert os.path.getsize(out) > 0, "the fixture must actually seal, or the bound is vacuous"
    assert peak < 1.25 * night_bytes, (
        f"the sealer held {peak / night_bytes:.2f}x the night ({peak / 1e6:.1f} MB of {night_bytes / 1e6:.1f} MB)"
    )


# ── THE REFUSAL MESSAGE, not only the kind (#6829: the 30 mutants mutate-diff named) ──────────────
# A test that reads the kind and not the detail lets every message fall to `None` with the suite still
# green: 30 of this diff's mutants were exactly that, plus the arguments the messages interpolate and
# the separator the manifest parser splits on. `unseal.verdict` publishes `<kind>: <detail>`, so the
# assertions below read the string a consumer reads. They are the PYTHON reader's prose; both readers
# are held to the same KIND above, and the Node twin writes its own sentences.
VECTOR = os.path.join(V.VECTOR_DIR, EXPECTED["seal"])


def test_the_manifest_parser_splits_on_TWO_spaces_and_names_what_it_could_not_parse():
    """BagIt separates the hash from the path by exactly two spaces, so a path may CONTAIN spaces and a
    single-space line is unparseable. A whitespace split would read both lines the same way, and the
    rest of the line IS the path — a split that keeps going, or one that takes the last field, renames
    the file the hash belongs to."""
    h = "a" * 64
    kept = unseal._manifest_paths({"m.txt": ("%s  data/a  b.csv\n" % h).encode()}, "m.txt")
    assert kept == {"data/a  b.csv": h}, "two spaces separate; every later space belongs to the path"
    one_space = "%s data/a.csv" % h
    with pytest.raises(unseal.SealRefused) as bad:
        unseal._manifest_paths({"m.txt": (one_space + "\n").encode()}, "m.txt")
    assert bad.value.kind == "zip"
    assert bad.value.detail == "m.txt: unparseable line %r" % one_space
    with pytest.raises(unseal.SealRefused) as gone:
        unseal._manifest_paths({}, "m.txt")
    assert gone.value.kind == "zip" and gone.value.detail == "m.txt missing or not UTF-8"


def test_a_hash_mismatch_names_TWELVE_digits_of_each_hash_and_an_absent_file_names_the_manifest():
    """The message is the whole value of this refusal: it tells the operator which stream moved and by
    how much it differs. Twelve digits of each hash, the one the bag holds first."""
    body = b"ecg bytes"
    got = hashlib.sha256(body).hexdigest()
    want = "b" * 64
    with pytest.raises(unseal.SealRefused) as bad:
        unseal._check_manifest({"data/a.csv": body, "m.txt": ("%s  data/a.csv\n" % want).encode()}, "m.txt")
    assert bad.value.kind == "manifest:data/a.csv"
    assert bad.value.detail == "SHA-256 %s… does not match the manifest's %s…" % (got[:12], want[:12])
    assert got[:12] in bad.value.detail and got[:13] not in bad.value.detail, "twelve digits, not thirteen"
    with pytest.raises(unseal.SealRefused) as absent:
        unseal._check_manifest({"m.txt": ("%s  data/ghost.csv\n" % want).encode()}, "m.txt")
    assert absent.value.kind == "manifest:data/ghost.csv"
    assert absent.value.detail == "listed in m.txt but absent from the bag"


def test_a_fingerprint_field_that_LIES_about_its_own_box_key_is_a_fingerprint_refusal(night, key, tmp_path):
    """BOTH halves must agree — the field, and the key the field claims to describe. A reader that
    refused only when the two disagreed TOGETHER would accept a header that names the pinned key and
    carries another one, which is §6 plant 4 with the fingerprint field repaired."""
    import base64 as b64

    garbage = b"\x04" + b"\x00" * 64

    def m(h):
        return {**h, "boxKey": b64.b64encode(garbage).decode(), "boxKeyFingerprint": PIN}

    p = str(tmp_path / "lie.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_header=m)
    py = _python(p)
    assert py["kind"] == "fingerprint", py
    assert py["detail"] == (
        "fingerprint: box key %s is not the pinned %s — an unknown key, whatever its signature says" % (PIN, PIN)
    )


def test_a_header_with_NO_box_key_is_a_fingerprint_refusal_and_not_a_crash(night, key, tmp_path):
    """An absent key reads as no key — the empty default is what keeps the hash of it a refusal rather
    than a TypeError, and a crash is UNKNOWN, which is not a refusal anybody can act on."""

    def m(h):
        return {**{k: v for k, v in h.items() if k != "boxKey"}, "boxKeyFingerprint": PIN}

    p = str(tmp_path / "nokey.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_header=m)
    py = _python(p)
    assert py["kind"] == "fingerprint", py
    assert py["detail"].startswith("fingerprint: box key %s is not the pinned %s" % (PIN, PIN))


def test_a_card_recipient_for_ANOTHER_keyId_is_no_recipient_for_THIS_seal(night, key, tmp_path):
    """The filter needs the kind AND the keyId. A card recipient minted for another key of the same box
    is not this seal's recipient, and the refusal names the keyId the reader wanted."""

    def m(h):
        return {**h, "recipients": [{**h["recipients"][0], "keyId": h["keyId"] + 1}]}

    p = str(tmp_path / "kid.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_header=m)
    py = _python(p)
    assert py["kind"] == "header", py
    assert py["detail"] == "header: no AES-KW card recipient for keyId %r" % (unseal.read_header(p)["keyId"],)


def test_a_stale_reissue_names_BOTH_revisions_and_the_box_and_the_night():
    """§4: a seal is re-issued, never patched. The message is how an operator tells a stale copy from a
    replay of another night, so it carries both revisions, the box and the night."""
    h = unseal.read_header(VECTOR)
    py = _python(VECTOR, known_revision=2)
    assert py["kind"] == "revision", py
    assert py["detail"] == (
        "revision: revision %d presented after revision %d was already seen for %s/%s — a stale re-issue"
        % (h["revision"], 2, h["boxId"], h["night"])
    )


def test_a_card_key_that_does_not_unwrap_names_the_keyId_it_tried():
    """One box holds several card keys over its life, so the keyId is what tells the holder of the wrong
    card which card the seal wants."""
    py = _python(VECTOR, card_key=bytes(range(16, 32)))
    assert py["kind"] == "card-key", py
    assert py["detail"] == (
        "card-key: the card key does not unwrap this seal's data key (keyId %s)" % unseal.read_header(VECTOR)["keyId"]
    )


def test_an_absent_Payload_Oxum_reads_as_an_EMPTY_string_and_the_refusal_prints_what_it_read(night, key, tmp_path):
    """∅ A `bag-info.txt` with no Payload-Oxum line carries no count, and the refusal must print what the
    reader actually held. `None` in that message would name a value the format never writes."""

    def m(bag):
        kept = [l for l in bag["bag-info.txt"].decode().splitlines() if not l.startswith("Payload-Oxum")]
        bag["bag-info.txt"] = ("\n".join(kept) + "\n").encode()
        lines = [l for l in bag["tagmanifest-sha256.txt"].decode().splitlines() if not l.endswith("bag-info.txt")]
        lines.append("%s  bag-info.txt" % hashlib.sha256(bag["bag-info.txt"]).hexdigest())
        bag["tagmanifest-sha256.txt"] = ("\n".join(sorted(lines)) + "\n").encode()
        return bag

    p = str(tmp_path / "ox.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_bag=m)
    data = {k: v for k, v in _base_bag(night).items() if k.startswith("data/")}
    got = "%d.%d" % (sum(len(v) for v in data.values()), len(data))
    py = _python(p)
    assert py["kind"] == "oxum", py
    assert py["detail"] == (
        "oxum: Payload-Oxum says , data/ holds %s (bytes.files) — the bag is not complete, "
        "checked before any hashing" % got
    )


def test_a_stream_in_data_that_the_manifest_omits_names_the_file_and_the_manifest(night, key, tmp_path):
    """The plant's whole point is that the manifest walk never reads the stream, so the refusal has to
    name the file the manifest omits and the manifest that omits it."""
    name = "unlisted stream with a flipped byte"
    path = _build_plant(name, PLANTS[name], night, key, tmp_path)
    py = _python(path)
    assert py["kind"] == "manifest:" + V.UNLISTED_STREAM, py
    assert py["detail"] == ("manifest:%s: present in data/ and not listed in manifest-sha256.txt" % V.UNLISTED_STREAM)


@pytest.mark.parametrize("blob", ["ab", 5])
def test_a_boxKey_that_is_not_base64_is_a_fingerprint_refusal_not_a_reader_crash(night, key, tmp_path, blob):
    """The fingerprint FIELD matches the pin, so the reader decodes the key blob to check it. A blob
    that does not decode is no key at all, so it is never the pinned one: a refusal by name."""
    pin = F.fingerprint(b"any pinned key")

    def m(h):
        return {**h, "boxKey": blob, "boxKeyFingerprint": pin}

    p = str(tmp_path / "b.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_header=m)
    assert _python(p, pin=pin)["kind"] == "fingerprint"
    if isinstance(blob, str):  # the Node reader's answer to a non-string blob is not this unit's to pin
        assert _node(p, pin=pin)["kind"] == "fingerprint", "the two readers agree"


def test_a_header_with_no_boxKey_is_a_fingerprint_refusal(night, key, tmp_path):
    pin = F.fingerprint(b"any pinned key")

    def m(h):
        return {k: v for k, v in {**h, "boxKeyFingerprint": pin}.items() if k != "boxKey"}

    p = str(tmp_path / "n.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key), mutate_header=m)
    assert _python(p, pin=pin)["kind"] == "fingerprint"


def test_the_null_spelling_is_no_consent_value_and_refuses_at_seal_time(night, key, tmp_path):
    """API sweep, 2026-12-13, capture-host/seal.py:98. The four-character string passed the guard and
    reached the clear header as a JSON string. Only "yes", "no" and None (not asked) are values."""
    with pytest.raises(seal.SealError, match="consent must be"):
        seal.seal_night(night, str(tmp_path / "null.tepna"), **V.seal_kwargs(key, consent="null"))
    p = str(tmp_path / "absent.tepna")
    seal.seal_night(night, p, **V.seal_kwargs(key, consent=None))
    assert _python(p)["consent"] is None


_BAG = dict(box_id="BOX", night="2026-06-10", revision=3, bagging_date="2026-06-11", total=1234, n_files=5)


def test_the_bag_info_is_EXACTLY_these_lines_in_key_order():
    """A direct pin of every field the clear bag-info carries, so a renamed key, a dropped value or a
    lost extra field fails here in milliseconds rather than deep inside a full seal-and-unseal run."""
    got = seal._bag_info_bytes(**_BAG, consent=None, extra_info={"Tepna-Extra": "x"})
    assert got == (
        "BagIt-Profile-Identifier: %s\n"
        "Bagging-Date: 2026-06-11\n"
        "Payload-Oxum: 1234.5\n"
        "Source-Organization: Tepna box BOX\n"
        "Tepna-Box-Id: BOX\n"
        "Tepna-Extra: x\n"
        "Tepna-Night: 2026-06-10\n"
        "Tepna-Research-Consent: null\n"
        "Tepna-Seal-Revision: 3\n" % F.FORMAT
    ).encode("utf-8")
    for given in ("yes", "no"):
        got = seal._bag_info_bytes(**_BAG, consent=given, extra_info=None)
        assert ("Tepna-Research-Consent: %s\n" % given).encode() in got and b"Tepna-Extra" not in got


def test_the_consent_refusal_says_what_IS_allowed_and_what_was_sent():
    with pytest.raises(seal.SealError) as e:
        seal._bag_info_bytes(**_BAG, consent="null", extra_info=None)
    assert str(e.value) == "consent must be 'yes', 'no' or None (not asked); got 'null'"


@pytest.mark.parametrize("tail", ["zeros", "second-copy"])
def test_bytes_after_the_payload_are_refused_by_BOTH_readers_as_payload(tmp_path, tail):
    """The signature holds the header and the payload only (Heron, read 23 S2). Both readers passed the
    vector with 4,096 zero bytes appended, and with a whole second copy of itself appended."""
    committed = open(os.path.join(V.VECTOR_DIR, EXPECTED["seal"]), "rb").read()
    extra = bytes(4096) if tail == "zeros" else committed
    f = str(tmp_path / EXPECTED["seal"])
    open(f, "wb").write(committed + extra)
    detail = "payload: %d bytes follow the payload, outside the signature" % len(extra)
    assert _python(f) == {"ok": False, "kind": "payload", "detail": detail}
    assert _node(f) == {"ok": False, "kind": "payload", "detail": detail}
    with pytest.raises(unseal.SealRefused) as e:
        unseal.read_header(f)
    assert e.value.kind == "payload"


def _framed(header, sig=b"s" * F.P256_SIG_BYTES, payload=b"pay", plen=None):
    """The clear frame of a seal, with no signature check behind it: `_split` reads the frame only."""
    return (
        F.MAGIC
        + bytes([F.VERSION])
        + len(header).to_bytes(4, "big")
        + header
        + len(sig).to_bytes(2, "big")
        + sig
        + (len(payload) if plen is None else plen).to_bytes(8, "big")
        + payload
    )


_OK_HEADER = json.dumps({"format": F.FORMAT}).encode()
_V = bytes([F.VERSION])


@pytest.mark.parametrize(
    "blob, kind, detail",
    [
        (b"PK", "magic", "not a tepna seal (magic b'PK')"),
        (F.MAGIC, "version", f"seal version b''; this reader knows {F.VERSION}"),
        (F.MAGIC + b"\xfe\x01", "version", f"seal version b'\\xfe'; this reader knows {F.VERSION}"),
        (F.MAGIC + _V + (9).to_bytes(4, "big") + b"{}", "header", "header truncated: 2 of 9 bytes"),
        (_framed(_OK_HEADER, sig=b"abc"), "signature", f"signature is 3 bytes, not {F.P256_SIG_BYTES}"),
        (_framed(b'{"format": "x"}'), "header", f"format is 'x', not {F.FORMAT!r}"),
        (_framed(b"[]"), "header", f"format is None, not {F.FORMAT!r}"),
        (_framed(_OK_HEADER, plen=8), "payload", "payload truncated: 3 of 8 bytes"),
        (_framed(_OK_HEADER) + b"zz", "payload", "2 bytes follow the payload, outside the signature"),
    ],
)
def test_each_refusal_of_the_frame_states_what_it_read(blob, kind, detail):
    with pytest.raises(unseal.SealRefused) as e:
        unseal._split(blob)
    assert (e.value.kind, e.value.detail) == (kind, detail)


def test_a_header_that_does_not_parse_is_quoted_with_its_error():
    with pytest.raises(unseal.SealRefused) as e:
        unseal._split(_framed(b"{"))
    assert e.value.kind == "header"
    assert e.value.detail.startswith("cannot parse the clear header: JSONDecodeError(")


def test_a_file_that_ends_after_the_version_byte_is_a_header_refusal():
    """The version was read and it is known, so the refusal must not name the version."""
    with pytest.raises(unseal.SealRefused) as e:
        unseal._split(F.MAGIC + _V)
    assert e.value.kind == "header"


def _bytes_under(folder):
    return {os.path.relpath(os.path.join(d, n), folder): open(os.path.join(d, n), "rb").read()
            for d, _, files in os.walk(folder) for n in files}  # fmt: skip


@pytest.mark.parametrize("argv", [[], ["--writ"], ["--write", "--selftest"]])
def test_the_generator_WRITES_NOTHING_without_its_flag(tmp_path, monkeypatch, capsys, argv):
    monkeypatch.setattr(V, "VECTOR_DIR", str(tmp_path / "vec"))
    with pytest.raises(SystemExit) as e:
        V.main(argv)
    assert e.value.code == 2 and not (tmp_path / "vec").exists()


def test_the_generators_self_test_rebuilds_in_a_scratch_folder_and_goes_red_on_a_changed_vector(
    tmp_path, monkeypatch, capsys
):
    committed = V.VECTOR_DIR
    before = _bytes_under(committed)
    assert V.main(["--selftest"]) == 0
    said = capsys.readouterr().out.splitlines()
    assert said == [f"input: {V.UPLOADS}, 5 of 5 files; vectors: {committed}", "selftest: 9 legs, 0 red"]
    assert _bytes_under(committed) == before and V.VECTOR_DIR == committed
    copy = tmp_path / "vec"
    shutil.copytree(committed, copy)
    monkeypatch.setattr(V, "VECTOR_DIR", str(copy))
    (copy / "plants" / "old.tepna").write_text("a plant that no rebuild makes")
    assert V.main(["--selftest"]) == 1
    assert "RED: the rebuild gives the committed bytes" in capsys.readouterr().out
    (copy / "plants" / "old.tepna").unlink()
    (copy / "test-card-key.txt").write_text("other")
    assert V.main(["--selftest"]) == 1
    assert "RED: the rebuild gives the committed bytes" in capsys.readouterr().out


@pytest.mark.parametrize("flag", ["--write", "--selftest"])
def test_the_generator_could_not_look_when_an_input_is_absent(tmp_path, monkeypatch, capsys, flag):
    monkeypatch.setattr(V, "UPLOADS", str(tmp_path))
    monkeypatch.setattr(V, "VECTOR_DIR", str(tmp_path / "vec"))
    assert V.main([flag]) == 2 and not (tmp_path / "vec").exists()
    said = capsys.readouterr()
    n = 3 if flag == "--write" else 5
    assert f"0 of {n} files" in said.out and "could not look: absent: " in said.err
