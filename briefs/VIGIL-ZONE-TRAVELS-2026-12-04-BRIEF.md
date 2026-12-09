<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-12-09 · **Created:** 2026-12-04

# The capture box records in the local zone of wherever it is

The owner ruled on 2026-12-04 in chat: "Vigil recording in Local time zone that can be different
around world". The owner added that the night start, the harvest and the processing records are
fixed in local hours. A fixed zone breaks the project the day the box reaches California, Japan or
Europe.

So the box's system zone is the capture zone, and it must move with the box. This brief lists what
already follows the system zone and the three gaps that do not.

## Prior work

Rule 0: `vigil system time zone follows location when the box travels, set timezone from GPS` →
`docs/VIGIL-GPS-STRATUM1.md`, `VIGIL-GPS-STRATUM1-2026-10-10-BRIEF.md`, the memory notes
`dc-trip-nights-are-clock-undisciplined`, `vigil-travels-watch-the-tailnet` and
`vigil-box-clock-facts`.

Board decision #12811 holds the first remedy. Memory note `capture-zone-follows-the-box` holds the
ruling.

## What already follows the system zone

Measured on `origin/main` at 2026-12-04 23:55Z.

1. The capture writers stamp local civil time with no zone, under the Clock Contract. A stamp is a
   floating `tMs`, so it reads the same in any viewer zone.
2. The daytime timers use `OnCalendar` times with no zone suffix, for example the 13:30 archive
   pull. systemd reads such a time in the system zone, so the schedule moves when the zone moves.
3. `capture.py` has a door for a deliberate zone change. The `/api/clock/tz` handler runs
   `timedatectl set-timezone` and then calls `reset_clock_anchor()`. An open recording takes one
   logged step, and the next file opens in the new zone.
4. `clockcfg.status()` reads the zone and reports `tz_set`.
5. The box has moved before. `nights_index.py` records an August 2026 tree with 32 recordings under
   `America/New_York`, 26 under `Asia/Tokyo` and 26 under UTC.

Vigil reads `America/New_York` now, with NTP synchronized.

## The three gaps

### Gap 1 — nothing sets the zone when the box arrives

An operator must set the zone by hand on the monitor page. A trip night before that step records in
the old zone, so its night window and its harvest hour are wrong. Vigil carries a GPS receiver
(`VIGIL-GPS-STRATUM1`), and a GPS fix gives the position.

Remedy: a helper reads the GPS position, looks the zone up in a local zone-boundary table, and calls
the existing `/api/clock/tz` door when the zone differs. It runs only while no sample file is open,
so no recording takes a step. The table ships with the repo, so the box needs no network. Installing
the helper is a change on vigil, so the owner deploys it.

Built (TZ-3, 2026-12-04): the table is the timezone-boundary polygon set of the pinned
`timezonefinder` package, which the owner installs at deploy (`capture-host/requirements-gps-zone.txt`).
The repo ships no polygon file. A nearest-point lookup over the box's own `zone1970.tab` was measured
first, on eight probe cities. It refused Sapporo and San Francisco and named `Europe/Zurich` for Munich.

### Gap 2 — a night does not record the zone it was recorded in

An off-box reader resolves a fold in its own process zone (row
`2026-12-02-localstamp-reads-the-fold-through-the-readers-zone`). After a trip, the reader has no way
to tell which nights came from which zone.

Remedy (board decision #12811):

1. At capture time, the host writes its system zone beside each night's stream. It writes an IANA
   name and the UTC offset in minutes.
2. An off-box reader resolves the fold from that value, never from its own zone.
3. A night with no recorded zone shows `zone_stated` false. The reader borrows no zone.

### Gap 3 — the CPAP device zone is a constant

`cpap_clock_companion.py` holds `DEVICE_ZONE_MIN = -240`. That value is a measured fact about the
AS11 clock today: 37 of 39 nights at UTC−4 (board #9613). A reset of the CPAP clock abroad makes the
constant wrong, and nothing would notice.

Remedy: the companion measures the device zone per night from its own offset, and refuses with a
named reason when the offset is not near a whole quarter hour. The constant becomes the expected
value and a tripwire, not the answer.

## Units

| unit | gap | owner of the change | needs a vigil deploy |
|---|---|---|---|
| TZ-1 | 2 | Heron | no — the next merged auto-update carries it |
| TZ-2 | 3 | the next free capture-host coder | no |
| TZ-3 | 1 | Wren builds, the owner deploys | yes |
| TZ-4 | 2 | Heron | no — the next merged auto-update carries it |

## Acceptance

- [x] TZ-1: each night carries its zone name and offset. An off-box reader in `UTC` and in
      `Asia/Tokyo` resolves the same fold as the box does. A night without the value shows
      `zone_stated` false. Built and tested by Heron on 2026-12-05: `capture-host/writers.py`,
      `capture-host/nightqc.py`, `capture-host/tests/test_night_zone.py`,
      `capture-host/tests/test_writer_utc_offset.py`. An undecidable zone refuses the span, and the
      reader resolves it in no zone of its own.
- [x] TZ-2: the companion measures the device zone per night and refuses an off-grid offset with a
      named reason. A test plants a device clock at UTC+9.
- [x] TZ-3: the helper sets the zone from a GPS fix through `/api/clock/tz`, only while no sample
      file is open. A test plants a fix in Japan and one in Europe. Built and tested by Wren on
      2026-12-04: `capture-host/gps_zone.py`, `capture-host/tests/test_gps_zone.py`. The owner deploy
      is still owed (`capture-host/systemd/tepna-gps-zone.service` lists the steps).
- [x] TZ-4: the CPAP clock companion folds each night in the zone that NIGHT states. The caller
      reads it from the night's own `STARTS.csv` through `nightqc.night_zone`. Built and tested by
      Heron on 2026-12-07: `capture-host/cpap_clock_companion.py`,
      `capture-host/tests/test_cpap_clock_companion.py`. A night that states no zone publishes
      `hostZoneMin`, both its ends and `measuredAtMs` as null under `host-zone-unstated`, and the
      sync read does not run at all. The file also carries `hostZoneStated` and `hostZoneSource`, so
      a consumer reads which arm answered. This closes row
      `2026-12-04-the-stated-capture-zone-reaches-no-deployed-unit`.
- [x] `capture-host/check.sh` passes for each unit. Heron ran the script on 2026-12-09 against
      `9bf4f0a`, in a worktree off that commit. It read `all gates green` at exit 0, over ruff,
      shellcheck, pytest, unwired, covscope, adoption, mypy-ratchet and format. The pytest step read
      14554 passed and 3 skipped, at 100.00 percent branch coverage over 35810 statements. The two
      advisory legs read `mypy=AT_BASELINE` and `devfloors=BELOW_FLOOR`, and the script holds both
      outside the gate.

## The tests that prove it

VERIFIED-BY capture-host/tests/test_night_zone.py#test_an_OFF_BOX_READER_resolves_the_FOLD_THE_BOX_WROTE_in_any_process_zone
VERIFIED-BY capture-host/tests/test_writer_utc_offset.py#test_append_start_RECORDS_THE_UTC_OFFSET_at_the_session_instant
VERIFIED-BY capture-host/tests/test_cpap_clock_companion.py#test_a_night_at_UTC_plus_9_carries_its_measured_zone_and_trips_the_wire
VERIFIED-BY capture-host/tests/test_cpap_clock_companion.py#test_an_off_grid_difference_refuses_with_its_own_reason_never_the_constant
VERIFIED-BY capture-host/tests/test_gps_zone.py#test_a_fix_in_japan_sets_tokyo
VERIFIED-BY capture-host/tests/test_gps_zone.py#test_a_fix_in_europe_sets_the_zone_the_polygon_holds
VERIFIED-BY capture-host/tests/test_cpap_clock_companion.py#test_the_sync_read_folds_its_rows_in_the_STATED_zone_not_the_boxs_fallback

Fleet-Session: Kestrel
