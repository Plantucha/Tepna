# tepna-capture — tests/test_webmon_other_site.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""A control request from a page of another site is refused, before its handler and before the token."""

import os

import pytest
import telemetry
import webmon
import yaml
from tests.test_webmon_api import _mk, _serve

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OTHER = {"Origin": "http://other.example"}
REFUSED = {"ok": False, "error": "a page of another site sent this request"}


@pytest.mark.parametrize(
    ("headers", "refused"),
    [
        ({}, False),  # curl and the scripts of the box
        ({"Host": "box.example"}, False),
        ({"Host": "box.example", "Origin": "http://box.example"}, False),
        ({"Host": "box.example", "Origin": "https://box.example"}, False),  # a proxy ended TLS
        ({"Host": "Box.example:8760", "Origin": "http://bOx.example:8760"}, False),
        ({"Host": "box.example:8760", "Origin": "http://box.example"}, True),  # another port is another site
        ({"Host": "box.example", "Origin": "http://other.example"}, True),
        ({"Host": "box.example", "Origin": "http://box.example.other.example"}, True),
        ({"Host": "box.example", "Origin": "null"}, True),  # a sandboxed frame or a local file
        ({"Host": "box.example", "Origin": ""}, True),
        ({"Host": "null", "Origin": "null"}, True),  # the text "null" names no host
        ({"Origin": "null"}, True),  # with no Host there is nothing to compare with
        ({"Sec-Fetch-Site": "same-origin", "Host": "inner", "Origin": "https://box.example"}, False),
        ({"Sec-Fetch-Site": "none"}, False),  # the user typed the address
        ({"Sec-Fetch-Site": "cross-site"}, True),
        ({"Sec-Fetch-Site": "same-site", "Host": "box.example", "Origin": "http://box.example"}, True),
        ({"Sec-Fetch-Site": ""}, True),
    ],
)
def test_the_headers_of_the_browser_decide(headers, refused):
    assert webmon.from_another_site(headers) is refused


def _paths(app, method):
    return sorted({r.resource.canonical for r in app.router.routes() if r.method == method})


def test_every_control_route_refuses_a_page_of_another_site(tmp_path):
    """The list comes from the router, so a new control route is in it without an edit here."""
    app, *_ = _mk(tmp_path)
    paths = _paths(app, "POST")
    assert {"/api/settings", "/api/daemon", "/api/forget", "/api/polar/recordings"} <= set(paths)

    async def go(c):
        out = []
        for p in paths:
            r = await c.post(p, json={}, headers=OTHER)
            out.append((p, r.status, await r.json()))
        return out

    assert _serve(app, go) == [(p, 403, REFUSED) for p in paths]


def test_a_control_route_uses_no_method_but_POST(tmp_path):
    """The check reads POST only, so a control route with another method would pass it."""
    app, *_ = _mk(tmp_path)
    assert {r.method for r in app.router.routes()} == {"GET", "HEAD", "POST"}


def test_a_refused_request_changes_no_file(tmp_path):
    """The same body with no `Origin` is written, so the first answer is not empty by accident."""
    app, _cfg, _st, cfg_path, _bus = _mk(tmp_path)
    body = {"enabled": False}

    async def go(c):
        out = []
        for headers in (OTHER, {}):
            r = await c.post("/api/alerts", json=body, headers=headers)
            out.append((r.status, os.path.exists(cfg_path)))
        return out

    assert _serve(app, go) == [(403, False), (200, True)]


def test_the_page_of_the_box_and_a_program_still_reach_the_handler(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        own = {"Origin": f"http://{c.host}:{c.port}"}
        ask = {"address": "99:99:99:99:99:99"}
        return [(await c.post("/api/polar/recordings", json=ask, headers=h)).status for h in (own, {}, OTHER)]

    assert _serve(app, go) == [400, 400, 403], "400 is the answer of the handler to an unknown address"


def test_a_page_of_another_site_can_not_use_a_token(tmp_path):
    cfg = {"root": str(tmp_path), "devices": [], "web": {"token": "s3cret"}}
    app = webmon.make_app(telemetry.TelemetryBus(), cfg, str(tmp_path / "config.yaml"), "", {"devices": {}}, None)

    async def go(c):
        ask = {"address": "99:99:99:99:99:99"}
        token = {"X-Tepna-Token": "s3cret"}
        return [
            (await c.post("/api/polar/recordings", json=ask, headers=h)).status
            for h in ({**token, **OTHER}, OTHER, {}, token)
        ]

    assert _serve(app, go) == [403, 403, 401, 400]


def test_a_reading_stays_open_to_a_link_from_another_page(tmp_path):
    app, *_ = _mk(tmp_path)

    async def go(c):
        return (await c.get("/api/state", headers={"Sec-Fetch-Site": "cross-site"})).status

    assert _serve(app, go) == 200


def test_the_example_config_opens_the_port_to_this_machine_only():
    with open(os.path.join(HERE, "config.example.yaml"), encoding="utf-8") as fh:
        assert yaml.safe_load(fh)["web"]["host"] == "127.0.0.1"


def test_the_monitor_lists_the_recordings_with_a_POST():
    with open(os.path.join(HERE, "monitor.html"), encoding="utf-8") as fh:
        page = fh.read()
    assert "polarAsk('/api/polar/recordings', {address})" in page
    assert "const post = b => api(path,{method:'POST'" in page
