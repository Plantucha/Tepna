# tepna-capture — tests/test_seal_anchor.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""THE ANCHOR SIDECAR (`seal_anchor.py`). The header's `anchor` field cannot hold a proof, so the proof
lives beside the seal. These tests hold the hand-written parser against bytes built here, byte by byte,
rather than against a file some other tool produced: a fixture a second implementation generates proves
only that the two agree.

Every refusal is planted. A parser that accepts a malformed proof hands a reader a time that nothing
backs, which is the §∅ failure wearing a cryptographic hat."""

import hashlib
import json
import os

import pytest

import seal_anchor as A


# ── proof builders, test-side on purpose ─────────────────────────────────────────────────────────────
# The module's own writers land with the calendar client. Building the bytes HERE keeps the fixture
# independent of the code under test.


def _varuint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | 0x80 if n else b)
        if not n:
            return bytes(out)


def _vb(b: bytes) -> bytes:
    return _varuint(len(b)) + b


def _file(digest: bytes, tree: bytes) -> bytes:
    return A.MAGIC + _varuint(1) + b"\x08" + digest + tree


def _att(tag: bytes, payload: bytes) -> bytes:
    return b"\x00" + tag + _vb(payload)


def _pending(uri: str) -> bytes:
    return _att(A.PENDING_TAG, _vb(uri.encode("latin-1")))


def _bitcoin(height: int) -> bytes:
    return _att(A.BITCOIN_TAG, _varuint(height))


SHA = hashlib.sha256(b"a sealed night").hexdigest()
DIG = bytes.fromhex(SHA)


# ── (1) the header ───────────────────────────────────────────────────────────────────────────────────


def test_a_proof_of_one_pending_calendar_parses_and_names_the_address():
    out = A.parse(_file(DIG, _pending("https://a.pool.example/")))
    assert out["digest"] == SHA
    assert out["attestations"] == [{"kind": "pending", "uri": "https://a.pool.example/"}]


def test_a_wrong_magic_a_wrong_version_and_a_wrong_file_hash_are_each_refused():
    with pytest.raises(A.AnchorError, match="the header is wrong"):
        A.parse(b"\x00" * 31 + b"\x01")
    with pytest.raises(A.AnchorError, match="proof version 2 is unknown"):
        A.parse(A.MAGIC + _varuint(2) + b"\x08" + DIG + _pending("x"))
    with pytest.raises(A.AnchorError, match="the file hash is not SHA-256"):
        A.parse(A.MAGIC + _varuint(1) + b"\x02" + DIG + _pending("x"))


def test_a_proof_that_stops_short_names_the_byte_it_reached():
    with pytest.raises(A.AnchorError, match="the proof ends early, at byte 20"):
        A.parse(A.MAGIC[:20])


def test_a_variable_length_integer_longer_than_the_format_allows_is_refused():
    with pytest.raises(A.AnchorError, match="a variable-length integer is too long"):
        A.parse(A.MAGIC + b"\x80" * 9 + b"\x01")


def test_a_byte_after_the_end_of_the_tree_is_refused():
    with pytest.raises(A.AnchorError, match=r"1 byte\(s\) after the end of the proof"):
        A.parse(_file(DIG, _pending("x") + b"\x7f"))


# ── (2) the operations ───────────────────────────────────────────────────────────────────────────────


def test_every_operation_runs_from_the_file_digest_and_the_attestation_sees_the_result():
    appended = DIG + b"\xaa\xbb"
    out = A.parse(_file(DIG, b"\xf0" + _vb(b"\xaa\xbb") + _bitcoin(900_000)))
    assert out["attestations"][0]["commitment"] is None
    assert "is 34 bytes, not 32" in out["attestations"][0]["defect"]
    assert len(appended) == 34  # the message the attestation saw, so the defect names the real length

    # prepend · reverse · hexlify · sha1 · sha256 — each leads to a 32-byte sha256 and a real commitment
    for tree, expect in (
        (b"\xf1" + _vb(b"\xcc") + b"\x08", hashlib.sha256(b"\xcc" + DIG).hexdigest()),
        (b"\xf2" + b"\x08", hashlib.sha256(DIG[::-1]).hexdigest()),
        (b"\xf3" + b"\x08", hashlib.sha256(SHA.encode()).hexdigest()),
        (b"\x02" + b"\x08", hashlib.sha256(hashlib.sha1(DIG).digest()).hexdigest()),
        (b"\x08" + b"\x08", hashlib.sha256(hashlib.sha256(DIG).digest()).hexdigest()),
    ):
        got = A.parse(_file(DIG, tree + _bitcoin(901_000)))
        assert got["attestations"] == [{"kind": "bitcoin", "height": 901_000, "commitment": expect}]


def test_an_unknown_operation_and_keccak256_are_both_refused_by_name():
    with pytest.raises(A.AnchorError, match="operation 0x55 is unknown"):
        A.parse(_file(DIG, b"\x55"))
    with pytest.raises(A.AnchorError, match="operation keccak256 has no hash here"):
        A.parse(_file(DIG, b"\x67"))


def test_a_hash_this_build_lacks_is_a_refusal_and_never_a_crash(monkeypatch):
    def absent(name):
        raise ValueError("unsupported hash type " + name)

    monkeypatch.setattr(A.hashlib, "new", absent)
    with pytest.raises(A.AnchorError, match="operation ripemd160 is absent from this build"):
        A.parse(_file(DIG, b"\x03" + _bitcoin(1)))


def test_an_operation_argument_and_an_operation_result_are_both_bounded():
    with pytest.raises(A.AnchorError, match=r"a field of 0 bytes is outside 1\.\.4096"):
        A.parse(_file(DIG, b"\xf0" + _vb(b"")))
    with pytest.raises(A.AnchorError, match="an operation result of 4128 bytes"):
        A.parse(_file(DIG, b"\xf0" + _vb(b"z" * 4096)))


def test_a_tree_deeper_than_the_format_allows_is_refused():
    with pytest.raises(A.AnchorError, match="the proof tree is deeper than 256"):
        A.parse(_file(DIG, b"\xf2" * 300))


def test_a_fork_carries_two_attestations_off_one_message():
    out = A.parse(_file(DIG, b"\xff" + _pending("https://a.example/") + _bitcoin(902_000)))
    assert [a["kind"] for a in out["attestations"]] == ["pending", "bitcoin"]


# ── (3) the attestations ─────────────────────────────────────────────────────────────────────────────


def test_an_attestation_tag_nobody_here_knows_is_recorded_and_never_guessed():
    out = A.parse(_file(DIG, _att(b"\x01" * 8, b"\x99\x99")))
    assert out["attestations"] == [{"kind": "unknown", "tag": "0101010101010101"}]


def test_an_attestation_payload_that_ends_early_or_runs_long_is_refused():
    with pytest.raises(A.AnchorError, match="an attestation payload ends early"):
        A.parse(_file(DIG, _att(A.BITCOIN_TAG, b"")))
    with pytest.raises(A.AnchorError, match="an attestation payload has bytes after its value"):
        A.parse(_file(DIG, _att(A.BITCOIN_TAG, _varuint(5) + b"\x00")))


def test_a_calendar_address_is_bounded_and_its_characters_are_checked():
    with pytest.raises(A.AnchorError, match="a calendar address of 2000 bytes"):
        A.parse(_file(DIG, _att(A.PENDING_TAG, _varuint(2000) + b"x" * 2000)))
    with pytest.raises(A.AnchorError, match="a calendar address of 5 bytes"):
        A.parse(_file(DIG, _att(A.PENDING_TAG, _varuint(5) + b"abc")))
    with pytest.raises(A.AnchorError, match="outside the allowed set"):
        A.parse(_file(DIG, _pending("a b")))


# ── (4) verify: does this proof prove THIS seal ───────────────────────────────────────────────────────


def test_a_proof_of_another_file_is_refused_as_wrong_digest():
    other = hashlib.sha256(b"a different night").hexdigest()
    out = A.verify(_file(bytes.fromhex(other), _pending("https://a.example/")), SHA)
    assert out == {
        "readable": True,
        "proves": False,
        "state": "wrong-digest",
        "reason": f"the proof commits to {other[:16]}…, not to this seal",
        "attestations": [{"kind": "pending", "uri": "https://a.example/"}],
        "pending": None,
        "bitcoin": None,
    }


def test_an_unreadable_proof_carries_the_parser_reason_and_nulls_every_finding():
    out = A.verify(b"nonsense", SHA)
    assert out == {
        "readable": False,
        "proves": False,
        "state": "unreadable",
        "reason": "the proof ends early, at byte 8",
        "attestations": None,
        "pending": None,
        "bitcoin": None,
    }


def test_a_claimed_block_height_reads_unchecked_because_no_explorer_was_asked():
    out = A.verify(_file(DIG, _bitcoin(903_000)), SHA)
    assert out["state"] == "bitcoin-unchecked" and out["proves"] is True
    assert out["bitcoin"] == [{"height": 903_000, "commitment": SHA}] and out["pending"] == []
    assert out["reason"] == "a block height is claimed; no explorer confirmed it here"


def test_a_calendar_that_holds_the_digest_with_no_block_yet_reads_pending():
    out = A.verify(_file(DIG, _pending("https://a.pool.example/")), SHA)
    assert out["state"] == "pending" and out["pending"] == ["https://a.pool.example/"]


def test_a_proof_whose_only_attestation_nobody_knows_carries_no_attestation_of_ours():
    out = A.verify(_file(DIG, _att(b"\x02" * 8, b"")), SHA)
    assert out["state"] == "no-attestation" and out["proves"] is True
    assert out["reason"] == "the proof carries 1 attestation(s), and none is of a kind this parser knows"
    assert out["attestations"] == [{"kind": "unknown", "tag": "0202020202020202"}]


# ── (5) the sidecar on disk ──────────────────────────────────────────────────────────────────────────


def _seal(tmp_path):
    p = tmp_path / "box1-2026-09-19.tepna"
    p.write_bytes(b"a sealed night")
    return str(p)


def test_an_absent_proof_is_recorded_as_null_with_a_named_reason(tmp_path):
    sp = _seal(tmp_path)
    path = A.write(sp, SHA, proof=None, reason="no-transport-at-close")
    obj = json.loads(open(path, encoding="utf-8").read())
    assert path == sp + ".anchor.json"
    assert obj["schema"] == "tepna.seal-anchor/1" and obj["sealSha256"] == SHA
    assert obj["seal"] == "box1-2026-09-19.tepna" and obj["digestAlgorithm"] == "sha256"
    assert obj["proof"] is None and obj["reason"] == "no-transport-at-close"
    for k in ("state", "attestations", "pending", "bitcoin"):
        assert obj[k] is None, k
    assert not os.path.exists(sp + ".ots")


def test_an_absent_proof_with_no_reason_is_refused_rather_than_written_blank(tmp_path):
    with pytest.raises(A.AnchorError, match="an absent proof needs a named reason"):
        A.record(_seal(tmp_path), SHA, proof=None, reason=None)


def test_adopting_a_proof_writes_the_bytes_beside_the_seal_and_records_the_parse(tmp_path):
    sp = _seal(tmp_path)
    proof = _file(DIG, _pending("https://a.pool.example/"))
    path = A.write(sp, SHA, proof=proof, reason=None)
    obj = json.loads(open(path, encoding="utf-8").read())
    assert open(sp + ".ots", "rb").read() == proof
    assert obj["proof"] == "box1-2026-09-19.tepna.ots"
    assert obj["proofSha256"] == hashlib.sha256(proof).hexdigest()
    assert obj["state"] == "pending" and obj["pending"] == ["https://a.pool.example/"]


def test_a_re_issue_drops_a_proof_adopted_for_the_bytes_it_replaced(tmp_path):
    sp = _seal(tmp_path)
    A.write(sp, SHA, proof=_file(DIG, _pending("https://a.example/")), reason=None)
    assert os.path.exists(sp + ".ots")
    A.write(sp, "deadbeef", proof=None, reason="no-transport-at-close")
    assert not os.path.exists(sp + ".ots")  # it described other bytes
    A.write(sp, "deadbeef", proof=None, reason="no-transport-at-close")  # and twice is not an error


def test_the_written_stamp_is_the_injected_instant(tmp_path):
    import datetime as dt

    obj = A.record(_seal(tmp_path), SHA, proof=None, reason="x", now=dt.datetime(2026, 12, 10, 5, 30, tzinfo=dt.UTC))
    assert obj["writtenAt"] == "2026-12-10T05:30:00Z"


def test_a_stamp_with_no_injected_instant_is_this_run(tmp_path):
    obj = A.record(_seal(tmp_path), SHA, proof=None, reason="x")
    assert obj["writtenAt"].endswith("Z") and len(obj["writtenAt"]) == 20


# ── (6) read: the state the audit re-derives every run ───────────────────────────────────────────────


def test_no_sidecar_at_all_reads_none_and_never_an_empty_state(tmp_path):
    assert A.read(_seal(tmp_path), SHA) is None


def test_a_sidecar_that_does_not_parse_or_is_not_an_object_is_named(tmp_path):
    sp = _seal(tmp_path)
    open(sp + ".anchor.json", "w", encoding="utf-8").write("{not json")
    assert "the sidecar does not parse" in A.read(sp, SHA)["reason"]
    open(sp + ".anchor.json", "w", encoding="utf-8").write('"a string"')
    out = A.read(sp, SHA)
    assert out["state"] is None and out["reason"] == "the sidecar is not an object"


def test_a_sidecar_that_will_not_open_at_all_is_named(tmp_path):
    sp = _seal(tmp_path)
    os.mkdir(sp + ".anchor.json")  # a directory where the record should be
    assert A.read(sp, SHA)["state"] == "unreadable"


def test_a_sidecar_recording_an_absence_reads_its_reason_back(tmp_path):
    sp = _seal(tmp_path)
    A.write(sp, SHA, proof=None, reason="no-transport-at-close")
    out = A.read(sp, SHA)
    assert out["state"] is None and out["reason"] == "no-transport-at-close" and out["proves"] is False


def test_the_state_comes_from_the_bytes_on_disk_and_not_from_the_stored_verdict(tmp_path):
    sp = _seal(tmp_path)
    A.write(sp, SHA, proof=_file(DIG, _bitcoin(904_000)), reason=None)
    assert A.read(sp, SHA)["state"] == "bitcoin-unchecked"
    # The seal is re-issued and the sidecar is hand-edited to keep its old claim. The audit re-derives.
    obj = json.loads(open(sp + ".anchor.json", encoding="utf-8").read())
    obj["state"] = "bitcoin-unchecked"
    obj["sealSha256"] = "deadbeef"
    open(sp + ".anchor.json", "w", encoding="utf-8").write(json.dumps(obj))
    assert A.read(sp, "deadbeef")["state"] == "wrong-digest"


def test_a_sidecar_whose_named_proof_has_vanished_is_unreadable_not_absent(tmp_path):
    sp = _seal(tmp_path)
    A.write(sp, SHA, proof=_file(DIG, _bitcoin(905_000)), reason=None)
    os.unlink(sp + ".ots")
    out = A.read(sp, SHA)
    assert out["state"] == "unreadable" and "does not open" in out["reason"]


# ── (7) the CLI an operator uses to adopt a proof fetched elsewhere ───────────────────────────────────


def test_the_cli_adopts_a_proof_prints_the_state_and_exits_zero(tmp_path, capsys):
    sp = _seal(tmp_path)
    pp = str(tmp_path / "p.ots")
    open(pp, "wb").write(_file(DIG, _pending("https://a.pool.example/")))
    assert A.main(["--seal", sp, "--proof", pp]) == 0
    out = capsys.readouterr().out
    assert "pending: a calendar holds the digest" in out and ".anchor.json" in out
    assert A.main(["--seal", sp]) == 0
    assert json.loads(capsys.readouterr().out)["state"] == "pending"


def test_the_cli_refuses_a_proof_of_another_file_with_exit_one(tmp_path, capsys):
    sp = _seal(tmp_path)
    pp = str(tmp_path / "p.ots")
    open(pp, "wb").write(_file(hashlib.sha256(b"other").digest(), _pending("https://a.example/")))
    assert A.main(["--seal", sp, "--proof", pp]) == 1
    assert "refused (wrong-digest)" in capsys.readouterr().out
    assert not os.path.exists(sp + ".anchor.json")


def test_the_cli_prints_what_it_found_when_no_sidecar_exists_yet(tmp_path, capsys):
    assert A.main(["--seal", _seal(tmp_path)]) == 0
    assert "no anchor sidecar beside box1-2026-09-19.tepna" in capsys.readouterr().out


def test_every_cli_usage_error_exits_two_and_prints_the_usage(tmp_path, capsys):
    sp = _seal(tmp_path)
    for argv in ([], ["--what", "x"], ["--seal"], ["--proof", "p"]):
        assert A.main(argv) == 2, argv
        assert "usage: seal_anchor.py" in capsys.readouterr().out
    assert A.main(["--seal", str(tmp_path / "absent.tepna")]) == 2
    assert "no such seal" in capsys.readouterr().out
    assert A.main(["--seal", sp, "--proof", str(tmp_path / "absent.ots")]) == 2
    assert "the proof does not open" in capsys.readouterr().out


def test_the_seals_own_digest_is_streamed_and_matches_hashlib(tmp_path):
    sp = _seal(tmp_path)
    assert A._sha256_file(sp) == SHA


# ── (8) the exact edge of every bound, and the bytes each writer leaves ───────────────────────────────
# A bound tested only from outside says nothing about where it sits: `n > LIMIT` and `n >= LIMIT` agree
# on every input but one. Each test below drives the ONE input that separates them, so a limit that
# moves by one is a failure here rather than a refusal an operator meets on a real proof.


def test_a_variable_length_integer_of_eight_bytes_is_read_rather_than_refused():
    longest = _varuint(1 << 49)
    assert len(longest) == 8  # the last group sits at shift 49, the last shift the format allows
    with pytest.raises(A.AnchorError, match="proof version 562949953421312 is unknown"):
        A.parse(A.MAGIC + longest + b"\x08" + DIG)


def test_a_calendar_address_of_exactly_the_limit_parses():
    uri = "a" * A.LIMITS["uri"]
    out = A.parse(_file(DIG, _pending(uri)))
    assert out["attestations"] == [{"kind": "pending", "uri": uri}]


def test_an_operation_result_of_exactly_the_limit_parses():
    arg = b"z" * (A.LIMITS["msg"] - len(DIG))
    out = A.parse(_file(DIG, b"\xf0" + _vb(arg) + _bitcoin(902_000)))
    assert "is 4096 bytes, not 32" in out["attestations"][0]["defect"]


def test_a_tree_of_exactly_the_depth_limit_parses_and_one_step_deeper_is_refused():
    # Each reversal is one level. An even count returns the message to the file digest, so the
    # attestation at the bottom commits to the digest itself and the depth is the only variable.
    out = A.parse(_file(DIG, b"\xf2" * A.LIMITS["depth"] + _bitcoin(903_000)))
    assert out["attestations"] == [{"kind": "bitcoin", "height": 903_000, "commitment": SHA}]
    with pytest.raises(A.AnchorError, match="the proof tree is deeper than 256"):
        A.parse(_file(DIG, b"\xf2" * (A.LIMITS["depth"] + 1) + _bitcoin(903_000)))


def test_append_puts_the_argument_after_the_message_and_never_before_it():
    arg = b"\xcc"
    out = A.parse(_file(DIG, b"\xf0" + _vb(arg) + b"\x08" + _bitcoin(904_000)))
    assert out["attestations"][0]["commitment"] == hashlib.sha256(DIG + arg).hexdigest()
    # The two orders hash to different digests, so the assertion above reads the order and not the bytes.
    assert hashlib.sha256(arg + DIG).hexdigest() != hashlib.sha256(DIG + arg).hexdigest()


def test_a_hash_the_build_lacks_names_the_reason_the_library_gave(monkeypatch):
    def absent(name):
        raise ValueError("no such codec " + name)

    monkeypatch.setattr(A.hashlib, "new", absent)
    with pytest.raises(A.AnchorError, match="absent from this build: no such codec ripemd160"):
        A.parse(_file(DIG, b"\x03" + _bitcoin(905_000)))


def test_the_wrong_digest_reason_quotes_sixteen_hex_characters_and_no_more():
    other = hashlib.sha256(b"other").digest()
    out = A.verify(_file(other, _bitcoin(906_000)), SHA)
    assert other.hex()[:16] + "…" in out["reason"]
    assert other.hex()[:17] not in out["reason"]
    assert out["readable"] is True and out["proves"] is False


def test_a_proof_this_parser_read_says_so_even_where_it_proves_nothing():
    good = A.verify(_file(DIG, _bitcoin(907_000)), SHA)
    assert good["readable"] is True and good["proves"] is True
    assert A.verify(b"junk", SHA)["readable"] is False


def test_the_sidecar_is_sorted_two_space_json_with_a_trailing_newline(tmp_path):
    import datetime as dt

    sp = _seal(tmp_path)
    at = dt.datetime(2026, 12, 10, 5, 30, tzinfo=dt.UTC)
    path = A.write(sp, SHA, proof=None, reason="no-transport-at-close", now=at)
    obj = A.record(sp, SHA, proof=None, reason="no-transport-at-close", now=at)
    raw = open(path, encoding="utf-8").read()
    # The writer's own shape, held against a rendering this test computes: two-space indent, keys
    # sorted, one trailing newline. A record a human diffs line by line is a record a human can read.
    assert raw == json.dumps(obj, indent=2, sort_keys=True) + "\n"
    assert raw.splitlines()[1].startswith('  "') and obj["writtenAt"] == "2026-12-10T05:30:00Z"


def test_the_stamp_is_utc_even_where_the_box_runs_fourteen_hours_ahead(tmp_path, monkeypatch):
    import datetime as dt
    import time

    monkeypatch.setenv("TZ", "Pacific/Kiritimati")  # UTC+14, so a local hour cannot pass for UTC
    time.tzset()
    try:
        stamp = A.record(_seal(tmp_path), SHA, proof=None, reason="x")["writtenAt"]
    finally:
        monkeypatch.undo()
        time.tzset()
    got = dt.datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.UTC)
    assert abs((got - dt.datetime.now(dt.UTC)).total_seconds()) < 120


def test_a_sidecar_that_does_not_parse_names_the_place_it_failed(tmp_path):
    sp = _seal(tmp_path)
    open(sp + ".anchor.json", "w", encoding="utf-8").write("{not json")
    out = A.read(sp, SHA)
    assert "line 1 column" in out["reason"] and out["proves"] is False


def test_a_sidecar_the_host_wrote_with_a_byte_order_mark_still_reads(tmp_path):
    sp = _seal(tmp_path)
    A.write(sp, SHA, proof=_file(DIG, _bitcoin(910_000)), reason=None)
    raw = open(sp + ".anchor.json", "rb").read()
    open(sp + ".anchor.json", "wb").write(b"\xef\xbb\xbf" + raw)
    # The bytes decide. A reader that opened this in text mode would refuse the mark as a parse error.
    assert A.read(sp, SHA)["state"] == "bitcoin-unchecked"


def test_a_vanished_proof_names_the_file_it_looked_for(tmp_path):
    sp = _seal(tmp_path)
    A.write(sp, SHA, proof=_file(DIG, _bitcoin(911_000)), reason=None)
    os.unlink(sp + ".ots")
    out = A.read(sp, SHA)
    assert "box1-2026-09-19.tepna.ots" in out["reason"] and out["proves"] is False


def test_the_state_the_audit_reads_back_carries_no_readable_flag(tmp_path):
    sp = _seal(tmp_path)
    A.write(sp, SHA, proof=_file(DIG, _bitcoin(912_000)), reason=None)
    out = A.read(sp, SHA)
    # `readable` answers "did the parser read these bytes", which `read` has already acted on. Leaving
    # it in the state would hand the audit a second truth to carry about one proof.
    assert "readable" not in out and out["proves"] is True


def test_the_cli_prints_the_state_as_sorted_two_space_json(tmp_path, capsys):
    sp = _seal(tmp_path)
    pp = str(tmp_path / "p.ots")
    open(pp, "wb").write(_file(DIG, _bitcoin(913_000)))
    assert A.main(["--seal", sp, "--proof", pp]) == 0
    capsys.readouterr()
    assert A.main(["--seal", sp]) == 0
    assert capsys.readouterr().out == json.dumps(A.read(sp, SHA), indent=2, sort_keys=True) + "\n"


def test_the_cli_records_the_digest_it_measured_for_the_seal(tmp_path, capsys):
    sp = _seal(tmp_path)
    pp = str(tmp_path / "p.ots")
    open(pp, "wb").write(_file(DIG, _bitcoin(914_000)))
    assert A.main(["--seal", sp, "--proof", pp]) == 0
    obj = json.loads(open(sp + ".anchor.json", encoding="utf-8").read())
    assert obj["sealSha256"] == SHA and obj["state"] == "bitcoin-unchecked"
    assert "bitcoin-unchecked" in capsys.readouterr().out


def test_the_cli_names_the_proof_it_could_not_open(tmp_path, capsys):
    sp = _seal(tmp_path)
    assert A.main(["--seal", sp, "--proof", str(tmp_path / "absent.ots")]) == 2
    out = capsys.readouterr().out
    assert "the proof does not open" in out and "absent.ots" in out
