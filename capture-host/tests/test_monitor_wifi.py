# tepna-capture — tests/test_monitor_wifi.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The Wi-Fi list of the monitor page carries the NAME ITSELF from a scan row to the connect request.

`wpa_cli` prints `Café` as `Caf\\xc3\\xa9`. The page shows that text, and the box joins by `ssid_hex`
(`wifi_join.name_bytes`). A page that drops the second value sends the printed text as the name, and
that join cannot succeed.

Runs the SHIPPED functions, extracted from monitor.html, under node with `$` and the requests stubbed —
the recipe of the card tests next door."""

import json
import os
import re
import shutil
import subprocess

import pytest

MON = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "monitor.html")

ROW = {"ssid": "Caf\\xc3\\xa9", "ssid_hex": "436166c3a9", "signal": -40, "security": "secured", "bssid": "aa:bb"}


def _source():
    src = open(MON, encoding="utf-8").read()
    out = []
    for n in ("wifiSignalBars", "wifiScan", "wifiSelect", "wifiConnect"):
        m = re.search(r"^(?:async )?function " + n + r"\(.*?\n\}$", src, re.M | re.S)
        assert m, f"{n}() is gone or reshaped in monitor.html — this test is stale, fix it"
        out.append(m.group(0))
    m = re.search(r"^document\.addEventListener\('click', \(e\)=>\{\n  const row = .*?\n\}\);$", src, re.M | re.S)
    assert m, "the click listener of the Wi-Fi list is gone or reshaped"
    out.append(m.group(0))
    return "\n".join(out)


def test_A_CLICK_ON_A_ROW_SENDS_THE_NAME_ITSELF_AND_THE_PRINTED_TEXT():
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the browser-lane extraction cannot run here")
    prog = (
        "const EL={}; const $=s=>EL[s]||(EL[s]={value:'',focus(){}});\n"
        "const esc=s=>String(s); let wifiPick=null, onClick=null; const sent=[];\n"
        "const document={addEventListener:(_t,f)=>{onClick=f;}}; const loadWifi=async()=>{};\n"
        f"const wifiPost=async(path,body)=>{{ sent.push([path,body]); return {{ok:true,networks:[{json.dumps(ROW)}]}}; }};\n"
        + _source()
        + "\n(async()=>{ await wifiScan({});\n"
        # The row is read back from the markup that the page wrote, so both ends of the attribute count.
        "  const html=EL['#wifiList'].innerHTML;\n"
        '  const row={getAttribute:n=>{const m=html.match(new RegExp(n+\'="([^"]*)"\')); return m&&m[1];}};\n'
        "  onClick({target:{closest:()=>row}}); $('#wifiPass').value='made up password';\n"
        "  await wifiConnect({}); console.log(JSON.stringify(sent[1])); })();\n"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    path, body = json.loads(r.stdout)
    assert path == "/api/wifi/connect"
    assert body == {
        "ssid": ROW["ssid"],
        "ssid_hex": ROW["ssid_hex"],
        "security": "secured",
        "remember": True,
        "passphrase": "made up password",
    }


@pytest.mark.parametrize("kind, icon, off", [("company", "🏢", True), ("secured", "🔒", False), ("open", "🔓", False)])
def test_A_COMPANY_NETWORK_HAS_ITS_OWN_MARK_AND_NO_CONNECT(kind, icon, off):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the browser-lane extraction cannot run here")
    prog = (
        "const EL={}; const $=s=>EL[s]||(EL[s]={value:'',focus(){}});\n"
        "const esc=s=>String(s); let wifiPick=null; const document={addEventListener(){}};\n"
        f"const wifiPost=async()=>({{ok:true,networks:[{json.dumps({**ROW, 'security': kind})}]}});\n"
        + _source()
        + "\n(async()=>{ await wifiScan({}); wifiSelect('Office', '"
        + kind
        + "', '00');\n  console.log(JSON.stringify({html:EL['#wifiList'].innerHTML, off:EL['#wifiConnectBtn'].disabled,"
        " pw:EL['#wifiPass'].disabled, hint:EL['#wifiPass'].placeholder})); })();\n"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    got = json.loads(r.stdout)
    assert [i for i in "🏢🔒🔓" if i in got["html"]] == [icon]
    assert got["off"] is off and got["pw"] is (kind != "secured")
    assert ("cannot join" in got["hint"]) is off
