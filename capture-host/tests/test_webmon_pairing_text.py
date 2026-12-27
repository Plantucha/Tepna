# tepna-capture — tests/test_webmon_pairing_text.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""A pairing request may store only text that is safe in a file name, and only streams the box can write."""

import os

import pytest
import webmon
from tests.test_webmon_api import H10, _mk, _serve

ALLOWED = "can hold letters, digits, spaces, dots and hyphens, 64 at most"


@pytest.mark.parametrize(
    "dev",
    [
        {},
        H10,
        {"vendor": "Wellue", "model": "O2Ring-S", "device_id": "CCCCCCCC", "streams": ["spo2", "acc"]},
        {"vendor": "Generic", "model": "HR-Strap", "device_id": "0A", "streams": ["hr"]},
        {"vendor": "Polar", "model": "Verity Sense", "device_id": "1.2"},
        {"device_id": 12345678},  # an unquoted ID in config.yaml
        {"device_id": "a" * 64},
        {"device_id_aliases": None, "streams": None},  # config.yaml holds neither
        {"device_id_aliases": [], "streams": []},
        {"device_id_aliases": ["AC0C301E", 12345678], "streams": sorted(webmon.KNOWN_STREAMS)},
    ],
)
def test_the_values_in_use_are_accepted(dev):
    assert webmon.refused_device_text(dev) == ""


@pytest.mark.parametrize("key", ["vendor", "model", "device_id", "device_id_aliases"])
@pytest.mark.parametrize(
    "value",
    [
        "a/b",
        "../a",
        "..",
        ".a",
        "-a",
        " a",
        "a_b",
        "a\\b",
        "a\nb",
        "a\n",
        "a\0",
        "a<b",
        "é",
        "a" * 65,
        "",
        None,
        True,
        1.5,
        ["a"],
    ],
)
def test_text_that_does_not_belong_in_a_file_name_is_refused(key, value):
    sent = ["OK1", value] if key == "device_id_aliases" else value
    assert webmon.refused_device_text({**H10, key: sent}) == f"{key} {ALLOWED}"


def test_good_aliases_do_not_hide_a_bad_model():
    assert webmon.refused_device_text({**H10, "model": "a/b", "device_id_aliases": ["OK1"]}) == f"model {ALLOWED}"


def test_a_number_is_judged_by_its_own_digits():
    assert webmon.refused_device_text({**H10, "device_id": -5}) == f"device_id {ALLOWED}"


@pytest.mark.parametrize("value", ["AC0C301E", {"a": 1}, 5, ""])
def test_the_aliases_are_a_list(value):
    assert webmon.refused_device_text({**H10, "device_id_aliases": value}) == "device_id_aliases must be a list"


@pytest.mark.parametrize("value", ["ecg", {"ecg": 1}, [1], ["ecg", None], [["ecg"]], 0, ""])
def test_the_streams_are_a_list_of_names(value):
    assert webmon.refused_device_text({**H10, "streams": value}) == "streams must be a list of names"


def test_a_stream_that_the_box_can_not_write_is_named():
    said = webmon.refused_device_text({**H10, "streams": ["zz", "ecg", "<b>", "zz"]})
    assert said == f"unknown stream(s): <b>, zz (known: {', '.join(sorted(webmon.KNOWN_STREAMS))})"


@pytest.mark.parametrize("stored", [[], [dict(H10)]])
@pytest.mark.parametrize("bad", [{"model": "a/b"}, {"streams": ["<b>"]}])
def test_a_refused_request_stores_nothing_and_starts_nothing(tmp_path, stored, bad):
    started = []
    app, cfg, _st, cfg_path, _bus = _mk(tmp_path, devices=[dict(d) for d in stored], spawn_device=started.append)

    async def go(c):
        r = await c.post("/api/remember", json={**H10, **bad})
        return r.status, await r.json()

    def on_disk():
        if not os.path.exists(cfg_path):
            return None
        with open(cfg_path, "rb") as fh:
            return fh.read()

    before = on_disk()
    status, body = _serve(app, go)
    assert (status, body) == (400, {"ok": False, "error": webmon.refused_device_text({**H10, **bad})})
    assert (cfg["devices"], started, on_disk()) == (stored, [], before)
