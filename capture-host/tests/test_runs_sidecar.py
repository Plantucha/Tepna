# tepna-capture — tests/test_runs_sidecar.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The one rule that says whether a RUNS sidecar accounts for its stream."""

import datetime
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import runs_sidecar as R  # noqa: E402
import writers  # noqa: E402

HEAD = "# stream=ppg min_run=4\nPhone timestamp;stream\n"


@pytest.mark.parametrize(
    "body, rows, fault",
    [
        ("", 5, "no-close-line"),
        ("# runs=0 errors=0\n", 5, "no-close-line"),  # it does not say what it examined
        ("# runs=0 errors=0 examined=5 channels=12;7\n", 5, "no-close-line"),  # a row ran into the line
        ("# runs=0 errors=0 examined=5 channels=1\n", 5, None),
        ("# runs=0 errors=0 examined=15 channels=3\n", 5, None),
        ("# runs=0 errors=0 examined=2 channels=1\n# runs=1 errors=0 examined=3 channels=1\n", 5, None),
        # an episode that was fed nothing reports 0 channels, and it does not lower the count owed
        ("# runs=0 errors=0 examined=10 channels=2\n# runs=0 errors=0 examined=0 channels=0\n", 5, None),
        # a writer that was never fed a row says nothing about the rows of the stream
        ("# runs=0 errors=0 examined=0 channels=0\n", 5, "errors=0 examined=0 of 5"),
        # each episode has its own channel count: 2 rows of 3 channels, then 3 rows of 1
        ("# runs=0 errors=0 examined=6 channels=3\n# runs=0 errors=0 examined=3 channels=1\n", 5, None),
        (
            "# runs=0 errors=0 examined=6 channels=3\n# runs=0 errors=0 examined=2 channels=1\n",
            5,
            "errors=0 rows=4 of 5",
        ),
        # 15 samples as the plain product wants, but 2 rows of 3 and 9 of 1 are 11 rows and not 5
        (
            "# runs=0 errors=0 examined=6 channels=3\n# runs=0 errors=0 examined=9 channels=1\n",
            5,
            "errors=0 rows=11 of 5",
        ),
        (
            "# runs=0 errors=1 examined=6 channels=3\n# runs=0 errors=0 examined=3 channels=1\n",
            None,
            "errors=1 rows=5 of unknown",
        ),
        ("# runs=0 errors=0 examined=14 channels=3\n", 5, "errors=0 examined=14 of 15"),
        # 14 samples of 3 channels are 4 rows and a part of one: the part is not dropped
        ("# runs=0 errors=0 examined=14 channels=3\n", 4, "errors=0 examined=14 of 12"),
        ("# runs=0 errors=0 examined=3 channels=1\n", 5, "errors=0 examined=3 of 5"),
        ("# runs=0 errors=0 examined=6 channels=1\n", 5, "errors=0 examined=6 of 5"),
        (
            "# runs=0 errors=1 examined=2 channels=1\n# runs=0 errors=2 examined=3 channels=1\n",
            5,
            "errors=3 examined=5 of 5",
        ),
        ("# runs=0 errors=0 examined=5 channels=1\n", None, "errors=0 examined=5 of unknown"),
        ("# runs=0 errors=0 examined=0 channels=0\n", 0, None),
        ("# runs=0 errors=0 examined=5 channels=0\n", 5, None),  # samples and no channel count: read as one channel
    ],
)
def test_fault(tmp_path, body, rows, fault):
    p = tmp_path / "RUNS.txt"
    p.write_text(HEAD + body)
    assert R.fault(str(p), rows) == fault


def test_an_absent_sidecar_is_a_fault_and_a_stray_byte_is_not(tmp_path):
    p = tmp_path / "RUNS.txt"
    assert R.fault(str(p), 5) == "absent"
    p.write_bytes(b"\xff\n# runs=0 errors=0 examined=5 channels=1\n")
    assert R.fault(str(p), 5) is None
    assert R.closes(str(p)) == [(0, 5, 1)]


@pytest.mark.parametrize(
    "body, fault",
    [
        ("", "no-close-line"),
        ("# final rule=clock-gap examined=4 rows=0 unexamined=1 errors=0\n", "no-close-line"),
        ("# final rule=counter-gap examined=4 rows=0 unexamined=1 errors=0;x\n", "no-close-line"),
        ("# final rule=counter-gap examined=4 rows=2 unexamined=1 errors=0\n", None),
        ("# final rule=counter-gap examined=3 rows=0 unexamined=1 errors=0\n", "errors=0 examined=4 of 5"),
        ("# final rule=counter-gap examined=5 rows=0 unexamined=1 errors=0\n", "errors=0 examined=6 of 5"),
        ("# final rule=counter-gap examined=4 rows=0 unexamined=1 errors=1\n", "errors=1 examined=5 of 5"),
        (  # two episodes: each has a first packet with none before it
            "# final rule=counter-gap examined=1 rows=0 unexamined=1 errors=0\n"
            "# final rule=counter-gap examined=2 rows=0 unexamined=1 errors=0\n",
            None,
        ),
    ],
)
def test_counter_fault(tmp_path, body, fault):
    p = tmp_path / "RUNS.txt"
    p.write_bytes(b"# stream=muse rule=counter-gap\n\xff\n" + body.encode())
    assert R.counter_fault(str(p), 5) == fault


def test_counter_fault_reads_what_the_writer_closes_with(tmp_path):
    raw = str(tmp_path / "x_RAW.txt")
    assert R.counter_fault(str(tmp_path / "x_RAWRUNS.txt"), 3) == "absent"
    sc = writers._CounterGapSidecar(raw, "muse")
    for prev, now in ((None, 7), (7, 8), (8, 11)):
        sc.count_step(datetime.datetime(2026, 1, 2, 22), prev, now, 1.0)
    sc.close()
    assert R.counter_fault(sc.path, 3) is None
    assert R.counter_fault(sc.path, 4) == "errors=0 examined=3 of 4"
