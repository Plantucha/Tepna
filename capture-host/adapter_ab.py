# tepna-capture — adapter_ab.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# A/B ONE BLE ADAPTER AGAINST ANOTHER, ON THE SAME SENSORS.
#
# Three dongles now sit on the box — a TP-Link UB500 (Realtek RTL8761B), the Intel onboard, and a
# Raytac MDBT50Q on Zephyr USB HCI. "Which one receives better?" is a measurable question and a
# datasheet cannot answer it: TX power and rated sensitivity say what a radio can do on a bench, not
# what it does through a duvet at 03:00 with the sensor on the far side of a sleeping body.
#
# ── WHAT IS COMPARED, AND WHY THESE THREE ─────────────────────────────────────────────────────────
#   RSSI          the direct signal-strength answer. Reported as MEDIAN plus the 10th percentile,
#                 because a link is not characterised by its typical moment — it is characterised by
#                 its bad ones. Two adapters can share a median and differ entirely in how deep the
#                 troughs go, and it is the troughs that drop packets.
#   link churn    reconnects per hour, from the daemon's own counter (`link_epoch`). A radio that holds one link all night and one that reconnects
#                 forty times can post the same RSSI while producing very different nights.
#   coverage      per-stream captured fraction, from the timeline. The outcome that actually matters:
#                 RSSI and churn are means, this is the end.
#
# ── WHY IT REFUSES TO COMPARE UNLABELLED NIGHTS ───────────────────────────────────────────────────
# Each night is read for the adapter stamped in its LINK sidecar (writers.LinkLogWriter). A night
# with no stamp predates that and CANNOT be attributed — this tool will say so and stop rather than
# let the operator supply the label from memory. The entire experiment is "which radio", so a
# remembered label is the one input that must never be trusted.
#
# It refuses two more pairs that hold no answer: a night whose files name two radios, because no row of
# it says which radio heard it, and two nights on one radio, because their difference is the night.
#
# ── AND WHY IT SAYS WHAT IT CANNOT CONTROL ────────────────────────────────────────────────────────
# This is an observational A/B, not a randomised one. Two nights differ in radio AND in body
# position, room temperature, battery level, how the strap sat. A 2 dB difference is not a finding; a
# 10 dB difference on every device probably is. The report prints the per-device deltas and leaves
# the verdict to a human, because the honest summary of one night against one night is "suggestive".
from __future__ import annotations

import itertools
import os
import statistics as _st

import link_distress
import timeline


def _pct(xs: list[float], p: float) -> float | None:
    if not xs:
        return None
    s = sorted(xs)
    i = max(0, min(len(s) - 1, int(round((p / 100.0) * (len(s) - 1)))))
    return s[i]


def _reconnects(samples: list[tuple]) -> tuple[int, str | None]:
    """(reconnects of one device, why some of them come from the weaker count). PURE.

    The daemon counts each reconnect in `link_epoch`, so the counter also holds one that fell between two
    rows. The edges of `connected` do not: the poller wrote no row while a radio recovered, and four
    recoveries in an hour then read as a measured 0 (board #25698, W3).

    A restart of the daemon sets the counter back, and `counter_growth` counts increases only. So the first
    connection after a restart is not in the count: the restart causes it, not the radio (Tern, board #25722).

    A file with no counter for this device keeps the edge count, and the reason says so."""
    counted = {path for *_, epoch, path in samples if epoch is not None}
    files = {path for *_, path in samples}
    n = link_distress.counter_growth([epoch for *_, epoch, _ in samples if epoch is not None])
    conn = [c for _, c, _, _, path in samples if path not in counted]
    n += sum(1 for a, b in itertools.pairwise(conn) if b == 1 and a == 0)
    if counted == files:
        return n, None
    return n, (
        f"{len(files - counted)} of {len(files)} LINK files hold no reconnect counter for this device, so only "
        "the changes between two rows are counted there"
    )


def night_profile(night_dir: str, devices: list[dict]) -> dict:
    """Everything one night says about link quality, keyed by device."""
    dirs = [night_dir]
    stamps = timeline.link_adapter(night_dir)
    link = timeline.read_link_rows(dirs)
    tl = timeline.build(night_dir, devices)
    cover = {}
    for d in tl.get("devices") or []:
        # Keyed by (address, name) as the timeline wrote them: the row below falls back to the address
        # for a nameless device, so a name-keyed map would miss it and publish `{}` for "not looked at".
        cover[(d.get("address"), d.get("name"))] = {
            s: v.get("coverage_pct") for s, v in (d.get("streams") or {}).items()
        }

    # `devices` is built in its own dict rather than through `out["devices"]`: `out` is genuinely
    # heterogeneous (str · list|None · dict), so its value type is `object`, and indexing an `object`
    # is not a type error the annotation can talk its way out of — it is the annotation being honest.
    dev_rows: dict[str, dict] = {}
    out: dict[str, object] = {
        "night": os.path.basename(night_dir.rstrip("/")),
        "adapter": sorted(set(stamps.values())) or None,
        "devices": dev_rows,
    }
    for d in devices:
        # A nameless device previously keyed its row under a literal `null` in the emitted JSON. The
        # address is the identity that always exists (`ble-identity-is-address-only`), so it is the
        # fallback; `keys` still carries both, so the sample lookup is unchanged either way.
        name = d.get("name") or d.get("address") or "?"
        keys = [d.get("address"), d.get("name"), *(d.get("name_aliases") or [])]
        samples = timeline.merge_link_samples(link, keys)
        rssi = [r for _, _, r, *_ in samples if r is not None]
        conn = [c for _, c, *_ in samples]
        span_h = ((samples[-1][0] - samples[0][0]) / 3600.0) if samples else 0.0  # one sample spans 0.0
        reconnects, weaker = _reconnects(samples)
        dev_rows[name] = {
            "samples": len(samples),
            "rssi_median": round(_st.median(rssi), 1) if rssi else None,
            "rssi_p10": _pct(rssi, 10),
            "rssi_worst": min(rssi) if rssi else None,
            "frac_below_85": round(sum(1 for r in rssi if r <= -85) / len(rssi), 3) if rssi else None,
            "connected_frac": round(sum(1 for c in conn if c) / len(conn), 3) if conn else None,
            "reconnects_per_h": round(reconnects / span_h, 2) if span_h > 0 else None,
            "reconnects_note": weaker,
            # None when the timeline holds no entry for this device; `{}` only when it examined the
            # device and found no stream.
            "coverage_pct": cover.get((d.get("address"), d.get("name"))),
        }
    return out


def _radios(profile: dict) -> set[str]:
    """The radio addresses that the stamps of one night name.

    `adapter=default` names no radio. It leaves only the hci index, and the indices change places when a
    controller restarts (`writers.LinkLogWriter`), so an index cannot tell one radio from another."""
    out = set()
    for stamp in profile.get("adapter") or []:
        for word in stamp.split():
            key, _, value = word.partition("=")
            if key == "adapter" and value not in ("", "default"):
                out.add(value.upper())
    return out


def refusals(a: dict, b: dict) -> list[str]:
    """Why this pair of nights cannot answer "which radio", one sentence each. Empty = it can."""
    out = [f"{night} names no radio: no adapter address in its LINK files" for night in unattributable(a, b)]
    for p in (a, b):
        named = _radios(p)
        if len(named) > 1:
            out.append(
                f"{p['night']} names {len(named)} radios ({', '.join(sorted(named))}): no row says which one heard it"
            )
    if not out and _radios(a) == _radios(b):
        out.append(
            f"both nights name one radio ({', '.join(_radios(a))}): their difference is not a difference of radios"
        )
    return out


def compare(a: dict, b: dict) -> dict:
    """B minus A, per device. Positive rssi delta = B received a STRONGER signal.

    `rows` is None when `refused` holds a reason: the pair gives no comparison, not an empty one."""
    refused = refusals(a, b)
    head = {"a": a["night"], "b": b["night"], "adapter_a": a["adapter"], "adapter_b": b["adapter"], "refused": refused}
    if refused:
        return {**head, "rows": None}
    rows = []
    for name in sorted(set(a["devices"]) | set(b["devices"])):
        da, db = a["devices"].get(name) or {}, b["devices"].get(name) or {}

        def d(k):
            x, y = da.get(k), db.get(k)
            return round(y - x, 2) if isinstance(x, (int, float)) and isinstance(y, (int, float)) else None

        rows.append(
            {
                "device": name,
                "a": da,
                "b": db,
                "d_rssi_median": d("rssi_median"),
                "d_rssi_p10": d("rssi_p10"),
                "d_frac_below_85": d("frac_below_85"),
                "d_reconnects_per_h": d("reconnects_per_h"),
            }
        )
    return {**head, "rows": rows}


def unattributable(*profiles: dict) -> list[str]:
    """Nights whose LINK sidecar names no radio — they cannot enter the comparison.

    Not a warning. The experiment is "which radio", so a night that cannot name its radio has nothing
    to contribute, and letting the operator supply the label from memory is precisely the assertion
    this whole file exists to avoid."""
    return [p["night"] for p in profiles if not _radios(p)]


def render(cmp_: dict) -> str:
    L = []
    L.append(f"  A: {cmp_['a']}  adapter={cmp_['adapter_a']}")
    L.append(f"  B: {cmp_['b']}  adapter={cmp_['adapter_b']}")
    L.append("")
    if cmp_["refused"]:
        return "\n".join([*L, *(f"  NOT COMPARED — {why}." for why in cmp_["refused"])])
    L.append(
        f"  {'device':22s} {'rssi med A/B':>16s} {'Δmed':>7s} {'p10 A/B':>14s} {'Δp10':>7s} "
        f"{'<-85dBm A/B':>15s} {'recon/h A/B':>13s}"
    )
    for r in cmp_["rows"]:
        a, b = r["a"], r["b"]

        def pair(k, f="{}"):
            x, y = a.get(k), b.get(k)
            return f"{'—' if x is None else f.format(x)}/{'—' if y is None else f.format(y)}"

        def delta(k):
            # 🔴 ABSENCE IS NULL, never a value (`CLAUDE.md` §∅). A delta of `0.0` is a legal
            # reading: `compare` rounds each median to 0.1 dB, so two nights that tie are ordinary. A
            # truthiness test printed the dash this table reserves for an absent measurement, so a
            # comparison that DID run read as one that never happened (Shrike #9526, verified by
            # Heron 2026-11-28). `pair` three lines above already tests presence the right way.
            v = r[k]
            return "—" if v is None else str(v)

        L.append(
            f"  {r['device']:22s} {pair('rssi_median'):>16s} {delta('d_rssi_median'):>7s} "
            f"{pair('rssi_p10'):>14s} {delta('d_rssi_p10'):>7s} "
            f"{pair('frac_below_85'):>15s} {pair('reconnects_per_h'):>13s}"
        )
    for r in cmp_["rows"]:
        for side in ("a", "b"):
            if r[side].get("reconnects_note"):
                L.append(f"  {r['device']}, night {side.upper()}: {r[side]['reconnects_note']}.")
    L.append("")
    L.append("  Δ is B − A. Positive Δrssi = B heard the sensor MORE strongly.")
    L.append("  One night vs one night is SUGGESTIVE, not conclusive: body position, room, battery and")
    L.append("  strap fit all moved too. Treat a few dB as noise; treat 10 dB on every device as real.")
    L.append("  The stamp names the radio of the box when each LINK file opened. A device pinned to its own")
    L.append("  adapter, or a change of adapter after that, is not in it.")
    return "\n".join(L)
