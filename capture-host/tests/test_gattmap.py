# tepna-capture — tests/test_gattmap.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""BLE-TRANSPORT-REDESIGN §1.1 — the expected attribute table, keyed on the Database Hash.

The defect being guarded: bleak snapshots BlueZ's D-Bus object tree while it is still being published,
and `_settle_gatt_chars` can only notice when one of TWO hardcoded UUIDs is absent. Measured on vigil
(#2372): seven failure events, six byte-identical, holding the Generic Attribute service ALONE — no
characteristics, vendor service absent entirely. A two-UUID heuristic cannot see that as partial except
by luck. Every plant below is that tree in a different disguise.
"""

import builtins
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import devcaps  # noqa: E402
import gattmap  # noqa: E402
from _srcscan import module_source  # noqa: E402

ADDR = "AA:BB:CC:DD:EE:FF"
H = "a1b2c3d4"
TABLE = {"0000FD56-0000-1000-8000-00805F9B34FB": 0x0010, "0000fd57-0000-1000-8000-00805f9b34fb": 0x0013}


@pytest.fixture(autouse=True)
def _clean():
    # `_gatt_record_table` now DERIVES a devcaps capability from the table it records (§1.3), so this
    # file's subject writes both records and leaking either between tests would make them order-dependent.
    gattmap.reset()
    devcaps.reset()
    yield
    gattmap.reset()
    devcaps.reset()


# ── THE RULE ────────────────────────────────────────────────────────────────────────────────────────
def test_PLANT_an_unrecorded_table_is_None_never_empty():
    """`{}` would assert "this peripheral has no characteristics", under which EVERY snapshot is
    complete — the oracle answering "fine" for a tree entirely in flight, which is the failure it
    exists to catch."""
    assert gattmap.expected(ADDR, H) is None
    assert gattmap.missing(ADDR, H, []) is None


def test_PLANT_recording_an_EMPTY_table_is_REFUSED():
    """The same claim, arriving by the front door. It must not be storable at all."""
    assert gattmap.record(ADDR, H, {}, source="probe") == ""
    assert gattmap.record(ADDR, H, None, source="probe") == ""
    assert gattmap.expected(ADDR, H) is None


def test_record_that_is_not_a_mapping_is_refused_not_raised():
    """It runs beside a live link, so a bad argument returns False rather than ending the night."""
    assert gattmap.record(ADDR, H, 7, source="probe") == ""


# ── THE ORACLE ──────────────────────────────────────────────────────────────────────────────────────
def test_a_complete_snapshot_reports_NOTHING_missing():
    gattmap.record(ADDR, H, TABLE, source="probe")
    assert gattmap.missing(ADDR, H, list(TABLE)) == []


def test_PLANT_the_2026_09_09_tree_is_caught_as_partial():
    """The measured failure: the Generic Attribute service alone, vendor service absent entirely."""
    gattmap.record(ADDR, H, TABLE, source="probe")
    partial = ["00002a05-0000-1000-8000-00805f9b34fb"]
    assert gattmap.missing(ADDR, H, partial) == sorted(k.lower() for k in TABLE)


def test_PLANT_a_tree_missing_something_OTHER_than_the_two_hardcoded_uuids_is_still_caught():
    """This is the whole reason the map beats `_settle_gatt_chars`'s two-UUID wait: a tree that HAS
    both named characteristics and is still incomplete reads as settled to the heuristic."""
    gattmap.record(ADDR, H, TABLE, source="probe")
    all_but_one = [k for k in list(TABLE)[:1]]
    assert gattmap.missing(ADDR, H, all_but_one) == ["0000fd57-0000-1000-8000-00805f9b34fb"]


def test_None_and_empty_list_are_DIFFERENT_answers():
    """`None` = no oracle for this device (fall back); `[]` = the oracle ran and the tree is complete.
    Collapsing them reinstates the ambiguity devcaps was built to remove one level down."""
    assert gattmap.missing(ADDR, H, []) is None  # nothing recorded
    gattmap.record(ADDR, H, TABLE, source="probe")
    assert gattmap.missing(ADDR, H, list(TABLE)) == []  # recorded and complete
    assert gattmap.missing(ADDR, H, []) != []  # recorded and empty tree → not complete


def test_uuid_comparison_is_case_insensitive_both_ways():
    gattmap.record(ADDR, H, {"ABCD": 1}, source="probe")
    assert gattmap.missing(ADDR, H, ["abcd"]) == []
    gattmap.record(ADDR, H, {"abcd": 1}, source="probe")
    assert gattmap.missing(ADDR, H, ["ABCD"]) == []


def test_an_observation_that_cannot_be_read_gives_no_verdict():
    """API sweep, 2026-12-13, capture-host/gattmap.py:230. An unreadable or absent observation is the
    "no verdict" case (None). Before, it read as an empty tree and reported the whole table missing."""
    gattmap.record(ADDR, H, TABLE, source="probe")
    assert gattmap.missing(ADDR, H, 5) is None
    assert gattmap.missing(ADDR, H, None) is None
    assert gattmap.missing(ADDR, H, ()) == sorted(k.lower() for k in TABLE)  # read, and empty


# ── STALENESS ───────────────────────────────────────────────────────────────────────────────────────
def test_PLANT_a_changed_database_hash_RE_DISCOVERS():
    """§1.1's done-when. The stored table describes a layout that no longer exists, so the honest
    answer is `None` — route back to discovery — not a stale table."""
    gattmap.record(ADDR, H, TABLE, source="probe")
    assert gattmap.expected(ADDR, "deadbeef") is None
    assert gattmap.missing(ADDR, "deadbeef", []) is None


def test_hash_normalises_bytes_and_case_so_one_device_is_one_record():
    gattmap.record(ADDR, b"\xa1\xb2\xc3\xd4", TABLE, source="probe")
    assert gattmap.expected(ADDR, "A1B2C3D4") is not None
    assert gattmap.expected(ADDR, b"\xa1\xb2\xc3\xd4") is not None


def test_a_device_with_NO_database_hash_is_checkable_against_itself_only():
    """Not a failure and not an error — a device this oracle cannot key. It answers for `None` and for
    nothing else, so it can never be checked against a hash it never published."""
    gattmap.record(ADDR, None, TABLE, source="probe")
    assert gattmap.expected(ADDR, None) is not None
    assert gattmap.expected(ADDR, H) is None
    gattmap.record(ADDR, "", TABLE, source="probe")
    assert gattmap.expected(ADDR, None) is not None  # "" normalises to None, not to a hash


def test_identity_is_the_ADDRESS_and_it_normalises():
    gattmap.record(ADDR.lower(), H, TABLE, source="probe")
    assert gattmap.expected(ADDR.upper(), H) is not None
    assert gattmap.expected("11:22:33:44:55:66", H) is None


# ── PERSISTENCE ─────────────────────────────────────────────────────────────────────────────────────
def test_the_map_survives_a_restart(tmp_path):
    """§1.1's done-when: a device's handle map survives a disconnect — and a deploy, which is the
    harder case, since the daemon restarts on every one."""
    p = str(tmp_path / "gattmap.json")
    gattmap.configure(p)
    gattmap.record(ADDR, H, TABLE, source="probe")
    gattmap.reset()
    gattmap.configure(p)
    assert gattmap.missing(ADDR, H, list(TABLE)) == []


def test_recorded_at_SURVIVES_a_restart_and_a_later_flush_for_another_unit(tmp_path):
    """MEASURED on vigil 2026-09-19 00:22: the loader rebuilt each record from three named keys and
    dropped `recorded_at`; the ring's first sighting then flushed the whole map and the Verity's
    16:35 stamp read `None` with its table unchanged. The daemon restarts on every deploy, so the
    stamp #2611 added lived only until the next deploy plus one new unit. The sequence here is the
    one that lost it — restart, then a `new` for a DIFFERENT address — not a restart alone, which
    never flushes."""
    p = tmp_path / "gattmap.json"
    gattmap.configure(str(p))
    gattmap.record(ADDR, H, TABLE, source="probe", now=1000)
    gattmap.reset()
    gattmap.configure(str(p))  # the deploy restart
    gattmap.record("00:11:22:33:44:55", None, {"2a00": 2}, source="probe", now=2000)  # new unit → flush
    raw = json.loads(p.read_text(encoding="utf-8"))
    assert raw[ADDR]["recorded_at"] == 1000
    assert raw["00:11:22:33:44:55"]["recorded_at"] == 2000


def test_a_record_written_before_the_stamp_existed_reloads_WITHOUT_one(tmp_path):
    """∅: a pre-#2611 record carries no stamp, and a reload must not invent one from its own clock —
    a bool or a string in that slot is equally not a time and is dropped rather than coerced."""
    p = tmp_path / "gattmap.json"
    p.write_text(
        json.dumps(
            {
                ADDR: {"db_hash": None, "chars": TABLE, "source": "connect-snapshot"},
                "00:11:22:33:44:55": {"db_hash": None, "chars": TABLE, "source": "x", "recorded_at": True},
                "00:11:22:33:44:66": {"db_hash": None, "chars": TABLE, "source": "x", "recorded_at": "1000"},
            }
        ),
        encoding="utf-8",
    )
    gattmap.configure(str(p))
    # `snapshot()` does not carry the stamp, so the only witness is the file after a real flush:
    # a new unit rewrites the whole map, and the three loaded records must come back stamp-less.
    gattmap.record("00:11:22:33:44:77", None, {"2a00": 2}, source="probe", now=3000)
    raw = json.loads(p.read_text(encoding="utf-8"))
    assert "recorded_at" not in raw[ADDR]
    assert "recorded_at" not in raw["00:11:22:33:44:55"]
    assert "recorded_at" not in raw["00:11:22:33:44:66"]
    assert raw["00:11:22:33:44:77"]["recorded_at"] == 3000


def test_configure_with_no_path_or_missing_file_is_a_clean_empty_map(tmp_path):
    gattmap.configure(None)
    assert gattmap.expected(ADDR, H) is None
    gattmap.configure(str(tmp_path / "nope.json"))
    assert gattmap.expected(ADDR, H) is None


def test_PLANT_a_corrupt_record_must_not_stop_a_night(tmp_path):
    p = tmp_path / "gattmap.json"
    p.write_text("{not json", encoding="utf-8")
    gattmap.configure(str(p))
    assert gattmap.expected(ADDR, H) is None


def test_PLANT_an_empty_table_ON_DISK_is_rejected_at_load(tmp_path):
    """The refusal must hold at the load door too, or a hand-edited file reinstates the claim."""
    p = tmp_path / "gattmap.json"
    p.write_text(json.dumps({ADDR: {"db_hash": H, "chars": {}}}), encoding="utf-8")
    gattmap.configure(str(p))
    assert gattmap.expected(ADDR, H) is None
    assert gattmap.missing(ADDR, H, []) is None


def test_malformed_rows_on_disk_are_skipped_not_fatal(tmp_path):
    p = tmp_path / "gattmap.json"
    p.write_text(json.dumps({ADDR: "not-a-dict", "22:33": {"chars": "nope"}}), encoding="utf-8")
    gattmap.configure(str(p))
    assert gattmap.expected(ADDR, H) is None


def test_a_non_dict_json_document_loads_as_empty(tmp_path):
    p = tmp_path / "gattmap.json"
    p.write_text(json.dumps([1, 2, 3]), encoding="utf-8")
    gattmap.configure(str(p))
    assert gattmap.expected(ADDR, H) is None


def test_source_defaults_when_absent_on_disk(tmp_path):
    p = tmp_path / "gattmap.json"
    p.write_text(json.dumps({ADDR: {"db_hash": H, "chars": {"abcd": 1}}}), encoding="utf-8")
    gattmap.configure(str(p))
    assert gattmap.snapshot()[ADDR]["source"] == "loaded"


def test_an_unwritable_path_does_not_break_capture(tmp_path):
    """Telemetry must never end a recording: the in-memory map still stands."""
    gattmap.configure(str(tmp_path / "ro" / "gattmap.json"))
    (tmp_path / "ro").mkdir()
    (tmp_path / "ro").chmod(0o500)
    try:
        assert gattmap.record(ADDR, H, TABLE, source="probe") in ("new", "changed")
        assert gattmap.missing(ADDR, H, list(TABLE)) == []
    finally:
        (tmp_path / "ro").chmod(0o700)


# ── REPORTING ───────────────────────────────────────────────────────────────────────────────────────
def test_snapshot_reads_through_the_accessor_so_the_rules_live_in_one_place():
    gattmap.record(ADDR, H, TABLE, source="probe")
    snap = gattmap.snapshot()
    assert snap[ADDR] == {"db_hash": H, "chars": 2, "source": "probe"}


def test_snapshot_of_an_empty_store_is_empty():
    assert gattmap.snapshot() == {}


# ── FAILURE PATHS — mirroring test_devcaps.py's shape, because the writer is the same writer ────────
def test_recording_never_raises_into_the_capture_path(monkeypatch, tmp_path):
    """A map note must never end a recording. The in-memory table still stands; only its persistence
    was lost — so the oracle keeps working for the rest of the night."""

    def boom():
        raise RuntimeError("disk gone")

    gattmap.configure(str(tmp_path / "g.json"))
    monkeypatch.setattr(gattmap, "_flush", boom)
    assert gattmap.record(ADDR, H, TABLE, source="probe") == ""
    assert gattmap.missing(ADDR, H, list(TABLE)) == []  # in-memory table survived the write failure


def test_PLANT_a_failed_write_leaves_no_half_written_map_and_no_tmp_litter(monkeypatch, tmp_path):
    """A half-written map read at the next boot is worse than none — that is why the write is atomic
    and the temp file is removed on failure."""

    def boom(*_a, **_k):
        raise RuntimeError("write failed")

    p = tmp_path / "g.json"
    gattmap.configure(str(p))
    monkeypatch.setattr(gattmap.json, "dump", boom)
    assert gattmap.record(ADDR, H, TABLE, source="probe") in ("new", "changed")  # in-memory write succeeded
    assert not p.exists()  # no half-written map
    assert [f for f in os.listdir(tmp_path) if f.startswith(".gattmap-")] == []


def test_even_a_failed_CLEANUP_does_not_reach_the_capture_path(monkeypatch, tmp_path):
    """Read-only volume: the temp file cannot be removed either. The ORIGINAL map is still intact,
    which is the property that matters — and capture continues regardless."""

    def bad_dump(*_a, **_k):
        raise RuntimeError("write failed")

    def bad_unlink(*_a, **_k):
        raise OSError("read-only")

    gattmap.configure(str(tmp_path / "g.json"))
    monkeypatch.setattr(gattmap.json, "dump", bad_dump)
    monkeypatch.setattr(gattmap.os, "unlink", bad_unlink)
    assert gattmap.record(ADDR, H, TABLE, source="probe") in ("new", "changed")
    assert gattmap.missing(ADDR, H, list(TABLE)) == []


# ── THE RECORDER in capture.py — record-only, and every failure path returns a string ───────────────
import asyncio  # noqa: E402


def _run(coro):
    return asyncio.new_event_loop().run_until_complete(coro)


class _Char:
    def __init__(self, uuid, handle):
        self.uuid, self.handle = uuid, handle


class _Svc:
    def __init__(self, chars):
        self.characteristics = chars


class _Client:
    """Minimal stand-in: only the surface `_gatt_record_table` actually touches."""

    def __init__(self, chars, read=None):
        self._svcs = [_Svc(chars)]
        self._read = read

    @property
    def services(self):
        return self._svcs

    async def read_gatt_char(self, _uuid):
        if isinstance(self._read, BaseException):
            raise self._read
        return self._read


def test_recorder_PLANT_unreadable_snapshot_is_not_an_empty_one():
    """∅ again, at the writer: a client with no snapshot has told us NOTHING. Recording an empty table
    there would store the claim `gattmap` refuses, and the oracle would later call every tree complete."""
    import capture

    class _NoSnapshot:
        @property
        def services(self):
            raise RuntimeError("Service Discovery has not been performed yet")

    assert _run(capture._gatt_record_table(_NoSnapshot(), ADDR)) == "snapshot unreadable"
    assert gattmap.expected(ADDR, None) is None


def test_recorder_an_empty_tree_records_nothing():
    import capture

    assert _run(capture._gatt_record_table(_Client([]), ADDR)) == ""
    assert gattmap.expected(ADDR, None) is None


def test_recorder_records_the_table_and_reads_the_hash_when_the_tree_SHOWS_it():
    import capture

    chars = [_Char(capture.GATT_DB_HASH_UUID, 0x0003), _Char("0000fd56-0000-1000-8000-00805f9b34fb", 0x0010)]
    out = _run(capture._gatt_record_table(_Client(chars, read=b"\xde\xad\xbe\xef"), ADDR))
    assert "2 char(s)" in out and "deadbeef" in out
    assert gattmap.missing(ADDR, "deadbeef", [c.uuid for c in chars]) == []


def test_recorder_NEVER_reads_the_hash_blind():
    """A device that does not publish 0x2B2A is not a failure — it records under a None hash. The read
    must not be attempted at all, so a device that would ERROR on it is unaffected."""
    import capture

    boom = _Client([_Char("0000fd56-0000-1000-8000-00805f9b34fb", 0x0010)], read=RuntimeError("must not be called"))
    out = _run(capture._gatt_record_table(boom, ADDR))
    assert "db_hash absent" in out
    assert gattmap.expected(ADDR, None) is not None


def test_recorder_an_unread_hash_is_None_never_a_fabricated_key():
    import capture

    chars = [_Char(capture.GATT_DB_HASH_UUID, 0x0003)]
    out = _run(capture._gatt_record_table(_Client(chars, read=RuntimeError("read failed")), ADDR))
    assert out == "new — 1 char(s), db_hash unread", "this unit publishes a hash, so it is not absent"
    # Shrike 848 S2: an unread hash is no key, so the `None` of a unit with no hash does not match it
    assert gattmap.expected(ADDR, None) is None
    assert gattmap.snapshot()[gattmap._norm(ADDR)] == {
        "db_hash": None,
        "chars": 1,
        "source": "connect-snapshot",
        "hash_unread": True,
    }


def test_recorder_one_failed_hash_read_does_not_erase_a_good_hash(tmp_path):
    """MEASURED on vigil: each failed read replaced the stored hash with None and logged "changed", and
    the next connect wrote the same hash back and logged "changed" again. The table never moved."""
    import capture

    gattmap.configure(str(tmp_path / "m.json"))
    chars = [_Char(capture.GATT_DB_HASH_UUID, 0x0003), _Char("abcd", 0x0010)]
    good = _Client(chars, read=b"\x4b\xcd")
    assert _run(capture._gatt_record_table(good, ADDR)) == "new — 2 char(s), db_hash 4bcd"
    before = (tmp_path / "m.json").read_bytes()
    assert _run(capture._gatt_record_table(_Client(chars, read=RuntimeError("read failed")), ADDR)) == ""
    assert (tmp_path / "m.json").read_bytes() == before, "an unread hash rewrote the record"
    assert gattmap.expected(ADDR, "4bcd") is not None
    assert _run(capture._gatt_record_table(good, ADDR)) == "", "the next good read is not a change"


def test_recorder_a_moved_table_is_stored_even_when_its_hash_is_unread():
    """The other side: an unread hash excuses the hash alone. A table that moved is still a change."""
    import capture

    _run(capture._gatt_record_table(_Client([_Char(capture.GATT_DB_HASH_UUID, 3)], read=b"\x4b"), ADDR))
    moved = _Client([_Char(capture.GATT_DB_HASH_UUID, 4)], read=RuntimeError("read failed"))
    assert _run(capture._gatt_record_table(moved, ADDR)) == "changed — 1 char(s), db_hash unread"
    assert gattmap.expected(ADDR, "4b") is None, "the old hash does not describe the new table"


def test_record_a_hash_that_went_ABSENT_is_still_a_change():
    """`hash_unread` defaults to False: a unit that stops publishing its hash has moved."""
    gattmap.record(ADDR, H, TABLE, source="probe")
    assert gattmap.record(ADDR, None, TABLE, source="probe") == "changed"
    assert gattmap.record(ADDR, None, TABLE, source="probe", hash_unread=True) == "same"
    assert gattmap.record("AA", None, TABLE, source="probe", hash_unread=True) == "new"


def test_recorder_is_SILENT_on_an_unchanged_table(monkeypatch):
    """The noise path, at the caller: `same` must produce no phrase, so no INFO line is logged."""
    import capture

    monkeypatch.setattr(capture.gattmap, "record", lambda *_a, **_k: "same")
    assert _run(capture._gatt_record_table(_Client([_Char("abcd", 1)]), ADDR)) == ""


def test_recorder_ANNOUNCES_a_new_or_changed_table(monkeypatch):
    import capture

    monkeypatch.setattr(capture.gattmap, "record", lambda *_a, **_k: "new")
    out = _run(capture._gatt_record_table(_Client([_Char("abcd", 1)]), ADDR))
    assert out.startswith("new — ") and "1 char(s)" in out


def test_recorder_reports_nothing_when_the_map_REFUSES_the_write(monkeypatch):
    import capture

    monkeypatch.setattr(capture.gattmap, "record", lambda *_a, **_k: "")
    assert _run(capture._gatt_record_table(_Client([_Char("abcd", 1)]), ADDR)) == ""


# ── THE WAIT HINT — a hint, never an assertion ──────────────────────────────────────────────────────
def test_wait_hint_is_None_when_nothing_was_recorded():
    """`None` is what makes the oracle safe to land dormant: the caller's union is unchanged, so a
    device nobody has recorded behaves exactly as it did before this existed."""
    assert gattmap.wait_hint(ADDR) is None


def test_wait_hint_IGNORES_the_hash_on_purpose():
    """The circularity it exists for: looking up by hash needs the hash, reading the hash needs the
    tree, and the tree is what the caller is waiting for. `expected()` stays hash-keyed; this does not."""
    gattmap.record(ADDR, H, TABLE, source="probe")
    assert gattmap.wait_hint(ADDR) == {k.lower() for k in TABLE}
    assert gattmap.expected(ADDR, "deadbeef") is None  # the hash-keyed accessor still refuses
    assert gattmap.wait_hint(ADDR) == {k.lower() for k in TABLE}  # the hint does not


def test_wait_hint_never_returns_an_empty_set(tmp_path):
    """Same rule as `expected`: an empty hint would mean "wait for nothing", which is indistinguishable
    from having no record and would hide the difference."""
    p = tmp_path / "g.json"
    p.write_text(json.dumps({ADDR: {"db_hash": H, "chars": {}}}), encoding="utf-8")
    gattmap.configure(str(p))
    assert gattmap.wait_hint(ADDR) is None


def test_wait_hint_for_an_unknown_address_is_None():
    gattmap.record(ADDR, H, TABLE, source="probe")
    assert gattmap.wait_hint("11:22:33:44:55:66") is None


# ── THE NOISE DEFECT — measured on vigil, 2026-09-17 (Wren) ─────────────────────────────────────────
def test_PLANT_an_UNCHANGED_table_writes_nothing_and_says_so(tmp_path):
    """~112 byte-identical records in one hour, one per ~34 s CPAP poll, every one the same 14
    characteristics and the same hash. Idempotent, so the map was never harmed — and >100 INFO lines
    an hour carrying no information, which is how a real event gets buried. An unchanged table must
    now write NOTHING and report `same`."""
    p = tmp_path / "g.json"
    gattmap.configure(str(p))
    assert gattmap.record(ADDR, H, TABLE, source="probe") == "new"
    before = p.read_bytes()
    mtime = p.stat().st_mtime_ns
    for _ in range(5):
        assert gattmap.record(ADDR, H, TABLE, source="probe") == "same"
    assert p.read_bytes() == before
    assert p.stat().st_mtime_ns == mtime  # not merely identical CONTENT — not rewritten at all


def test_a_CHANGED_table_is_the_event_the_oracle_cares_about(tmp_path):
    gattmap.configure(str(tmp_path / "g.json"))
    assert gattmap.record(ADDR, H, TABLE, source="probe") == "new"
    assert gattmap.record(ADDR, "deadbeef", TABLE, source="probe") == "changed"  # hash moved
    assert gattmap.record(ADDR, "deadbeef", {"abcd": 1}, source="probe") == "changed"  # table moved
    assert gattmap.record(ADDR, "deadbeef", {"abcd": 1}, source="probe") == "same"


def test_the_outcome_distinguishes_a_FIRST_sighting_from_the_hundredth_confirmation():
    """The bool it returned before could not express this: the caller could not tell a fresh table
    from the hundredth confirmation of an old one, which is exactly what produced the noise."""
    assert gattmap.record(ADDR, H, TABLE, source="probe") == "new"
    assert gattmap.record(ADDR, H, TABLE, source="probe") == "same"


def test_recorded_at_is_stamped_and_is_NOT_a_last_confirmed_field(tmp_path):
    """The Database Hash IS the staleness signal by design, so a matching hash already means current.
    A last-confirmed stamp would need a write on every connect — the cost just removed. This records
    when the table was FIRST seen or last CHANGED, and the test pins that it does not drift on a
    confirmation."""
    gattmap.configure(str(tmp_path / "g.json"))
    gattmap.record(ADDR, H, TABLE, source="probe", now=1000)
    gattmap.record(ADDR, H, TABLE, source="probe", now=9999)  # a confirmation
    raw = json.loads((tmp_path / "g.json").read_text(encoding="utf-8"))
    assert raw[ADDR]["recorded_at"] == 1000
    gattmap.record(ADDR, "deadbeef", TABLE, source="probe", now=9999)  # a real change
    raw = json.loads((tmp_path / "g.json").read_text(encoding="utf-8"))
    assert raw[ADDR]["recorded_at"] == 9999


def test_recorded_at_defaults_to_the_clock_when_not_supplied(tmp_path):
    gattmap.configure(str(tmp_path / "g.json"))
    gattmap.record(ADDR, H, TABLE, source="probe")
    raw = json.loads((tmp_path / "g.json").read_text(encoding="utf-8"))
    assert raw[ADDR]["recorded_at"] > 1_700_000_000


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# REACHABILITY FROM THE WEARABLE RAILS (GATT-HANDLE-MAP §2b③, the defect Wren measured 2026-09-18)
# ══════════════════════════════════════════════════════════════════════════════════════════════════
def test_every_wearable_RAIL_reaches_the_recorder():
    """THE DEFECT THIS NEGATES, measured on vigil 2026-09-18 (Wren): `_gatt_record_table` had EXACTLY
    ONE caller, inside `_cpap_ble_connect`, and the wearable connect paths held ZERO gattmap references.
    So the map's silence on H10 / Verity / O2Ring was a fact about the WIRING, not about the devices —
    and a night of wearing them would have produced exactly the same silence. The live proof was a
    Verity worn twice that day with `gattmap.json` unchanged and no record line either time.

    The bar is the negation of that measurement: every rail that opens a wearable link must CALL the
    recorder. Asserted over the AST rather than by grepping the file, so it is a statement about each
    function's body and cannot be satisfied by the identifier appearing in a comment or in a sibling
    rail. A rail added later with no record call fails here, which is the point — this is the check
    that would have caught the original omission."""
    import ast as _ast

    tree = _ast.parse(module_source("capture.py"))
    bodies = {n.name: n for n in _ast.walk(tree) if isinstance(n, (_ast.FunctionDef, _ast.AsyncFunctionDef))}

    # value = the recorder entry point that rail must reach. The wearables go through the
    # `_gatt_record_rail` wrapper; CPAP calls the table recorder directly and is kept here so a
    # regression on the rail that ALREADY worked also reds.
    RAILS = {
        "run_polar": ("_gatt_record_rail", "Polar H10 + Verity Sense (PMD + the SIG Heart Rate char)"),
        "run_viatom": ("_gatt_record_rail", "Wellue/Viatom O2Ring (legacy Viatom protocol)"),
        "run_oxyii": ("_gatt_record_rail", "Wellue O2Ring-S / T8520 (OxyII protocol)"),
        "_cpap_ble_connect": ("_gatt_record_table", "CPAP AS11 — the rail that already had it"),
    }
    missing = []
    for rail, (entry, why) in RAILS.items():
        fn = bodies.get(rail)
        assert fn is not None, f"{rail} no longer exists — update this test deliberately, not reflexively"
        calls = {c.func.id for c in _ast.walk(fn) if isinstance(c, _ast.Call) and isinstance(c.func, _ast.Name)}
        if entry not in calls:
            missing.append(f"{rail} ({why}) — no call to {entry}")
    assert not missing, "rails that open a link and never record their GATT table: " + "; ".join(missing)


def test_the_recorder_is_a_NO_OP_on_a_second_call_in_one_connect():
    """Why calling the recorder from several streams of one connect is safe, which is what lets each rail
    record from whichever stream subscribes first without tracking which one did. `client.services` is a
    snapshot frozen at connect, so the second call sees identical bytes: `record` answers "same" and
    `_gatt_record_table` returns "" — no write, and nothing logged. Without this property the four call
    sites would risk a false "changed" on a device that never changed."""
    import capture

    chars = [_Char(capture.GATT_DB_HASH_UUID, 0x0003), _Char("00002a37-0000-1000-8000-00805f9b34fb", 0x0011)]
    client = _Client(chars, read=b"\x11\x22\x33\x44\x55\x66\x77\x88\x99\xaa\xbb\xcc\xdd\xee\xff\x00")

    first = _run(capture._gatt_record_table(client, ADDR))
    assert first and "new" in first, f"the first call must RECORD, got {first!r}"
    assert _run(capture._gatt_record_table(client, ADDR)) == "", (
        "a second call in the same connect must be silent — not a write, not a 'changed'"
    )


def test_the_rail_wrapper_logs_ONLY_when_something_was_written(monkeypatch, caplog):
    """Both directions of the wrapper's one branch, because the quiet direction is the load-bearing one.
    `_gatt_record_table` returns "" for a refused table AND for a byte-identical one — and the CPAP path
    measured ~112 identical records an hour at one per ~34 s, so logging those was >100 INFO lines an
    hour carrying no information. Four rails makes that worse, not better."""
    import logging
    import capture

    async def _wrote(_client, _addr):
        return "new — 14 char(s), db_hash 4bcd397d"

    monkeypatch.setattr(capture, "_gatt_record_table", _wrote)
    with caplog.at_level(logging.INFO, logger=capture.log.name):
        _run(capture._gatt_record_rail(object(), ADDR, "Polar H10"))
    assert any("GATT table recorded" in r.message for r in caplog.records)

    async def _silent(_client, _addr):
        return ""

    caplog.clear()
    monkeypatch.setattr(capture, "_gatt_record_table", _silent)
    with caplog.at_level(logging.INFO, logger=capture.log.name):
        _run(capture._gatt_record_rail(object(), ADDR, "Polar H10"))
    assert not caplog.records, "a refused or byte-identical table must log NOTHING"


# ── §1.3 · THE CAPABILITY BRANCH — residue 2026-09-16-devcaps-has-no-branch-consumer ────────────────


def test_psftp_mtu_char_literal_matches_polar_psftp():
    """The literal in `capture` is a COPY (polar_psftp pulls bleak; `import capture` stays stdlib-clean),
    so it needs a guard or it drifts silently and the capability starts measuring nothing."""
    import capture
    import polar_psftp

    assert capture.PSFTP_MTU_CHAR == polar_psftp.MTU_CHAR


def test_clock_gate_UNMEASURED_falls_back_to_the_vendor_string_and_does_NOT_stop_syncing():
    """∅ AT THE BRANCH, and the load-bearing arm. `bool(None)` is False, so coercing here would silently
    stop writing the clock on every device not yet in the map. Unmeasured MUST behave as today."""
    import capture

    assert capture.clock_sync_capable(None, True) is True
    assert capture.clock_sync_capable(None, False) is False


def test_clock_gate_a_MEASURED_capability_OUTRANKS_the_configured_label_both_ways():
    """The point of the conversion: a vendor string someone typed loses to what the unit was observed to
    expose. Both directions, because only one of them is the convenient one."""
    import capture

    assert capture.clock_sync_capable(True, False) is True  # mislabelled unit now gets its clock
    assert capture.clock_sync_capable(False, True) is False  # labelled polar, but has no PS-FTP


def test_recorder_DERIVES_the_psftp_capability_from_the_recorded_table():
    import capture

    chars = [_Char(capture.PSFTP_MTU_CHAR, 0x001E), _Char("0000fd56-0000-1000-8000-00805f9b34fb", 0x0010)]
    _run(capture._gatt_record_table(_Client(chars), ADDR))
    assert devcaps.get(ADDR, "psftp") is True
    assert devcaps.source(ADDR, "psftp") == "gatt-mtu-char, table of 2"


def test_recorder_records_a_MEASURED_False_when_the_table_lacks_it_not_a_None():
    """A recorded table WITHOUT the characteristic is a measurement, not an absence of one — that is the
    whole difference between this and `_has_contact_bit`, which is a session fact."""
    import capture

    _run(capture._gatt_record_table(_Client([_Char("0000fd56-0000-1000-8000-00805f9b34fb", 0x0010)]), ADDR))
    assert devcaps.get(ADDR, "psftp") is False


def test_a_MEASURED_False_names_the_size_of_the_table_it_came_from():
    """API sweep, 2026-12-14, capture.py `_gatt_record_table`. The map accepts any table that is not
    empty, so a partial discovery writes `psftp: False` exactly as a unit without the characteristic
    does. The table size in the source is what lets a reader tell a 1-char snapshot from a full tree."""
    import capture

    full = [_Char("0000fd56-0000-1000-8000-00805f9b34fb", 0x0010)] + [
        _Char(f"0000{0x2A00 + i:04x}-0000-1000-8000-00805f9b34fb", 0x0020 + i) for i in range(13)
    ]
    _run(capture._gatt_record_table(_Client(full[:1]), ADDR))
    assert (devcaps.get(ADDR, "psftp"), devcaps.source(ADDR, "psftp")) == (False, "gatt-mtu-char, table of 1")
    _run(capture._gatt_record_table(_Client(full), ADDR))
    assert (devcaps.get(ADDR, "psftp"), devcaps.source(ADDR, "psftp")) == (False, "gatt-mtu-char, table of 14")


def test_recorder_BACKFILLS_the_capability_on_an_UNCHANGED_table():
    """ "same" means the TABLE was already stored, NOT that the capability was. A unit recorded before this
    landed has a table and no capability; gating the derive on ("new","changed") would leave it unmeasured
    until its firmware happened to change."""
    import capture

    chars = [_Char(capture.PSFTP_MTU_CHAR, 0x001E)]
    _run(capture._gatt_record_table(_Client(chars), ADDR))
    devcaps.reset()  # the pre-landing state: table stored, no capability
    assert devcaps.get(ADDR, "psftp") is None
    assert _run(capture._gatt_record_table(_Client(chars), ADDR)) == ""  # "same" — nothing logged
    assert devcaps.get(ADDR, "psftp") is True  # ...but the capability landed


def test_recorder_derives_NOTHING_from_a_REFUSED_table():
    """`""` is a refusal. A capability derived from a table the map rejected would be a fact with no
    evidence behind it — the shape §∅ forbids one layer up."""
    import capture

    assert _run(capture._gatt_record_table(_Client([]), ADDR)) == ""
    assert devcaps.get(ADDR, "psftp") is None


def test_the_rolling_change_is_LOGGED_on_basis_change_and_not_once_per_reconnect(caplog):
    """The conversion is a behaviour change distributed over time: as the map fills, each unit moves from
    vendor-string to measured logic with nothing marking it. Log the transition — but the gate runs every
    ~70 s reconnect, so a line per evaluation buries the event instead of surfacing it."""
    import capture

    capture._CLOCK_CAP_BASIS.pop("dev", None)
    with caplog.at_level("INFO"):
        assert capture._clock_gate("dev", ADDR, True) is True  # unmeasured → vendor string
        for _ in range(4):
            capture._clock_gate("dev", ADDR, True)  # same basis: silent
        assert sum("clock-sync gate" in r.message for r in caplog.records) == 1
        devcaps.record(ADDR, "psftp", False, source="gatt-mtu-char")  # the map fills in
        assert capture._clock_gate("dev", ADDR, True) is False  # measurement outranks the label
        assert sum("clock-sync gate" in r.message for r in caplog.records) == 2
    capture._CLOCK_CAP_BASIS.pop("dev", None)


# ── WHY THE MAP IS EMPTY — the word beside the count (GATT-HANDLE-MAP §1.1) ─────────────────────────
def test_the_STORE_WORD_separates_the_four_facts_an_empty_map_reports_identically(tmp_path):
    """`snapshot() == {}` is the answer for all four, so the count cannot be the surface.

    The corrupt store is the one that matters: the loader clears the map on any exception by design,
    so without this word a box whose store rotted reads exactly like a box that recorded nothing."""
    assert gattmap.store_state() == "unconfigured"
    gattmap.configure(None)
    assert gattmap.store_state() == "unconfigured"
    gattmap.configure(str(tmp_path / "nope.json"))
    assert gattmap.store_state() == "absent"
    clean = tmp_path / "clean.json"
    clean.write_text(json.dumps({ADDR: {"db_hash": H, "chars": {}}}), encoding="utf-8")
    gattmap.configure(str(clean))
    assert gattmap.snapshot() == {}
    assert gattmap.store_state() == "empty"
    rotten = tmp_path / "rotten.json"
    rotten.write_text("{not json", encoding="utf-8")
    gattmap.configure(str(rotten))
    assert gattmap.snapshot() == {}
    assert gattmap.store_state() == "unreadable"


def test_a_payload_that_PARSED_and_is_not_a_map_of_units_reads_UNREADABLE_not_EMPTY(tmp_path):
    """A JSON list is a corrupt store. Calling it `empty` would promise a clean read of nothing."""
    p = tmp_path / "gattmap.json"
    p.write_text(json.dumps(["not", "a", "map"]), encoding="utf-8")
    gattmap.configure(str(p))
    assert gattmap.snapshot() == {}
    assert gattmap.store_state() == "unreadable"


def test_the_WORD_speaks_for_an_EMPTY_map_only_and_one_recorded_unit_outranks_it(tmp_path):
    """A box with no file yet reads `absent`, and the first record makes the map itself the answer."""
    gattmap.configure(str(tmp_path / "gattmap.json"))
    assert gattmap.store_state() == "absent"
    gattmap.record(ADDR, H, TABLE, source="probe")
    assert gattmap.store_state() == "loaded"
    gattmap.reset()
    assert gattmap.store_state() == "unconfigured"


def test_a_unit_that_published_NO_DATABASE_HASH_is_VISIBLE_in_the_snapshot(tmp_path):
    """§1.1: the fallback to the UUID path must be visible, never silent. The hash cell holds `None`,
    the device's own silence, and the count beside it is a real count over a real table."""
    gattmap.configure(str(tmp_path / "gattmap.json"))
    gattmap.record(ADDR, None, TABLE, source="connect-snapshot")
    snap = gattmap.snapshot()
    assert snap[ADDR] == {"db_hash": None, "chars": 2, "source": "connect-snapshot"}
    assert gattmap.store_state() == "loaded"
    assert [a for a, u in snap.items() if u["db_hash"] is None] == [ADDR]


# ── THE LOADER'S OWN CONTRACT — survivors of the diff-scoped gate on PR 7617 ─────────────────────────
def test_the_STORE_is_read_as_UTF8_whatever_the_box_locale_says(tmp_path, monkeypatch):
    """A stored `source` or UUID can hold a non-ASCII character, and `encoding=None` hands the decode
    to the box locale. The CALL is the observable: a box in any locale must read the same bytes, and a
    run on a UTF-8 box cannot tell the two apart from the value alone."""
    p = tmp_path / "gattmap.json"
    p.write_text(
        json.dumps({ADDR: {"db_hash": H, "chars": TABLE, "source": "pröbe"}}, ensure_ascii=False),
        encoding="utf-8",
    )
    seen = {}
    real = builtins.open

    def spy(target, *a, **kw):
        if str(target).endswith("gattmap.json"):
            seen.update(kw)
        return real(target, *a, **kw)

    monkeypatch.setattr(builtins, "open", spy)
    gattmap.configure(str(p))
    monkeypatch.undo()
    assert seen.get("encoding") == "utf-8", "the store decodes the same on a box with any locale"
    assert gattmap.snapshot()[ADDR]["source"] == "pröbe"


def test_a_REFUSED_row_does_not_END_the_load_of_the_rows_behind_it(tmp_path):
    """`continue` skips one record. `break` would drop every record behind the first refused one, and
    this is ONE file for every unit the box ever saw — so the loss would grow with the fleet.

    The `source` of the good row rides through the same assertion: the loader rebuilds each record
    from named keys, so a key read wrong there replaces the recorded source with the `loaded` default."""
    p = tmp_path / "gattmap.json"
    p.write_text(
        json.dumps(
            {
                "AA:BB:CC:DD:EE:01": "not-a-dict",
                "AA:BB:CC:DD:EE:02": {"db_hash": H, "chars": {}},
                ADDR: {"db_hash": H, "chars": TABLE, "source": "probe"},
            }
        ),
        encoding="utf-8",
    )
    gattmap.configure(str(p))
    snap = gattmap.snapshot()
    assert list(snap) == [ADDR], "both refused rows are absent, and the good row behind them is not"
    assert snap[ADDR] == {"db_hash": H, "chars": 2, "source": "probe"}


def test_reset_returns_the_PATH_to_ABSENT_and_never_to_an_EMPTY_STRING(tmp_path):
    """∅ An empty string is a present-but-empty value standing in for absence. Every reader here tests
    the path for truth, so the two behave alike today, and that is exactly why the shape needs a pin: a
    later reader that joins or logs the path would print `""` as a real one."""
    gattmap.configure(str(tmp_path / "gattmap.json"))
    gattmap.reset()
    assert gattmap._PATH is None
    assert gattmap.store_state() == "unconfigured"


# ── Shrike 848: a partial walk is not recorded, and an unread hash is no key ──────────────────────────
def test_recorder_a_tree_WITHOUT_a_needed_char_is_not_recorded(caplog):
    """S1. The tree holds one needed characteristic and not the other: a walk that did not finish. It is
    logged, and the map stays empty. The same tree with both needed characteristics is recorded."""
    import logging
    import capture

    rx, tx = "a6220003-35f1-4b20-afae-cb089d2044aa", "a6220002-35f1-4b20-afae-cb089d2044aa"
    part = _Client([_Char("00002a05-0000-1000-8000-00805f9b34fb", 0x0002), _Char(rx, 0x0011)])
    with caplog.at_level(logging.INFO, logger="tepna-capture"):
        assert _run(capture._gatt_record_table(part, ADDR, need=(rx.upper(), tx.upper()))) == ""
    assert gattmap.expected(ADDR, None) is None and gattmap.snapshot() == {}
    assert [r.getMessage() for r in caplog.records if "NOT recorded" in r.getMessage()] == [
        f"{ADDR}: GATT table NOT recorded — a partial walk, {tx} absent"
    ]
    whole = _Client([_Char("00002a05-0000-1000-8000-00805f9b34fb", 0x0002), _Char(rx, 0x0011), _Char(tx, 0x0013)])
    assert (
        _run(capture._gatt_record_table(whole, ADDR, need=(rx.upper(), tx.upper())))
        == "new — 3 char(s), db_hash absent"
    )


def test_recorder_names_EVERY_absent_needed_char(caplog):
    """Two needed characteristics absent: both are named, in order, and nothing is recorded."""
    import logging
    import capture

    with caplog.at_level(logging.INFO, logger="tepna-capture"):
        assert _run(capture._gatt_record_table(_Client([_Char("abcd", 1)]), ADDR, need=("AA", "bb"))) == ""
    assert [r.getMessage() for r in caplog.records if "NOT recorded" in r.getMessage()] == [
        f"{ADDR}: GATT table NOT recorded — a partial walk, aa,bb absent"
    ]
    assert gattmap.snapshot() == {}


def test_expected_a_moved_table_with_an_UNREAD_hash_answers_for_no_hash():
    """S2. A good table at hash 4b, then a moved table whose hash read failed. The stored record has
    `db_hash` null, and `expected()` must not match it against the `None` of a unit with no hash, nor
    against the old hash. The next good read stores the real hash and clears the flag."""
    moved = {"abcd": 1, "ef01": 2}
    assert gattmap.record(ADDR, "4b", {"abcd": 1}, source="t") == "new"
    assert gattmap.record(ADDR, None, moved, source="t", hash_unread=True) == "changed"
    assert gattmap.snapshot()[gattmap._norm(ADDR)]["hash_unread"] is True
    assert gattmap.expected(ADDR, None) is None
    assert gattmap.expected(ADDR, "4b") is None
    assert gattmap.record(ADDR, "7c", moved, source="t") == "changed"
    assert "hash_unread" not in gattmap.snapshot()[gattmap._norm(ADDR)]
    assert gattmap.expected(ADDR, "7c") == moved


def test_expected_CONTROL_a_unit_that_publishes_NO_hash_still_matches_None():
    """The control for the test above. A unit without the hash characteristic records under `None` with
    no flag, and `expected(addr, None)` answers with its table, as before."""
    assert gattmap.record(ADDR, None, {"abcd": 1}, source="t") == "new"
    assert "hash_unread" not in gattmap.snapshot()[gattmap._norm(ADDR)]
    assert gattmap.expected(ADDR, None) == {"abcd": 1}


def test_expected_an_UNREAD_flag_survives_a_reload(tmp_path):
    """S2 across a deploy: the store keeps `hash_unread`, so the reloaded record still refuses `None`.
    A record with no flag on disk reloads with no flag and still matches `None`."""
    p = str(tmp_path / "gattmap.json")
    gattmap.configure(p)
    assert gattmap.record(ADDR, None, {"abcd": 1}, source="t", hash_unread=True) == "new"
    assert gattmap.record("11:22:33:44:55:66", None, {"ef01": 2}, source="t") == "new"
    gattmap.configure(p)
    assert gattmap.expected(ADDR, None) is None
    assert gattmap._MAPS[gattmap._norm(ADDR)]["hash_unread"] is True
    assert gattmap.expected("11:22:33:44:55:66", None) == {"ef01": 2}
    assert "hash_unread" not in gattmap._MAPS[gattmap._norm("11:22:33:44:55:66")]


def test_expected_and_snapshot_a_stored_table_that_is_NOT_a_non_empty_dict_is_no_table():
    """The loader refuses these on disk; a record in memory can still hold one. An empty dict and a
    list of pairs under a MATCHING hash are no table: `expected` answers None, and the snapshot counts
    0, not the list's length."""
    gattmap._MAPS[gattmap._norm(ADDR)] = {"db_hash": "4b", "chars": {}, "source": "t"}
    assert gattmap.expected(ADDR, "4b") is None
    gattmap._MAPS[gattmap._norm(ADDR)] = {"db_hash": "4b", "chars": [["abcd", 1]], "source": "t"}
    assert gattmap.expected(ADDR, "4b") is None
    assert gattmap.snapshot()[gattmap._norm(ADDR)]["chars"] == 0


# ── a partial walk under the same hash ──────────────────────────────────────────────────────────
def test_a_strict_SUBSET_under_the_same_READ_hash_is_refused_and_the_full_table_stays(tmp_path):
    """THE DEFECT: the short table replaced the full one, and `missing()` then answered `[]` for each later
    partial tree. The oracle said "complete" for the exact fault it exists to find."""
    p = tmp_path / "g.json"
    gattmap.configure(str(p))
    assert gattmap.record(ADDR, H, TABLE, source="probe") == "new"
    before = p.read_bytes()
    (first, *_rest) = TABLE.items()
    short = dict([first])
    assert gattmap.record(ADDR, H, short, source="probe") == ""
    assert p.read_bytes() == before, "a refusal writes nothing"
    assert len(gattmap.expected(ADDR, H)) == 2
    assert gattmap.missing(ADDR, H, short) == ["0000fd57-0000-1000-8000-00805f9b34fb"]


def test_the_other_differences_under_the_same_hash_are_still_a_change():
    """The refusal is for a strict subset only: a larger table, a moved handle and a different set are news."""
    (first, second) = TABLE.items()
    gattmap.record(ADDR, H, dict([first]), source="probe")
    assert gattmap.record(ADDR, H, TABLE, source="probe") == "changed", "the whole table replaces a partial one"
    assert gattmap.record(ADDR, H, {first[0]: 0x0099}, source="probe") == "changed", "a handle moved"
    assert gattmap.record(ADDR, H, dict([second]), source="probe") == "changed"


def test_a_shorter_table_is_stored_when_the_hash_is_absent_unread_or_different():
    """An absent hash proves nothing about the layout, so nothing says which of two tables is the whole one."""
    (first, *_rest) = TABLE.items()
    short = dict([first])
    gattmap.record(ADDR, None, TABLE, source="probe")
    assert gattmap.record(ADDR, None, short, source="probe") == "changed"
    gattmap.record(ADDR, H, TABLE, source="probe")
    assert gattmap.record(ADDR, "deadbeef", short, source="probe") == "changed"
    gattmap.record(ADDR, H, TABLE, source="probe")
    assert gattmap.record(ADDR, None, short, source="probe", hash_unread=True) == "changed"


def test_a_stored_row_that_is_no_table_does_not_refuse_the_next_one(monkeypatch):
    monkeypatch.setitem(gattmap._MAPS, gattmap._norm(ADDR), {"db_hash": gattmap._norm_hash(H), "chars": None})
    assert gattmap.record(ADDR, H, TABLE, source="probe") == "changed"


def test_recorder_derives_no_capability_from_a_partial_table():
    """The partial table lacked the PSFTP characteristic, and the recorder wrote a measured False for it."""
    import capture

    whole = _Client([_Char(capture.GATT_DB_HASH_UUID, 1), _Char(capture.PSFTP_MTU_CHAR, 2)], read=b"\x4b")
    part = _Client([_Char(capture.GATT_DB_HASH_UUID, 1)], read=b"\x4b")
    assert _run(capture._gatt_record_table(whole, ADDR)) != ""
    assert devcaps.get(ADDR, "psftp") is True
    assert _run(capture._gatt_record_table(part, ADDR)) == ""
    assert devcaps.get(ADDR, "psftp") is True
