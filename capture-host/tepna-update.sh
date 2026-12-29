#!/usr/bin/env bash
# tepna-update.sh — Tepna Vigil
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Finish a deploy without a human. Runs UNPRIVILEGED, as `vigil`, on a timer.
#
# WHY THIS EXISTS. Three measured staleness events, one class — a deploy step that needs a person does
# not happen (VIGIL-AUTO-UPDATE §1):
#   • 2026-07-30  the daemon served the pre-fix build; the restart wanted a password nobody was awake to type
#   • 2026-08-03  the daemon ran FOUR DAYS of stale code — the pull had happened, nothing restarted the unit
#   • 2026-08-04  #914's root helpers sat eight days behind the checkout, unnoticed
# Note that automating `git pull` ALONE fixes none of the three. The pull was never the missing step.
#
# WHY IT DOES NOT RUN AS ROOT, AND WILL NOT INSTALL /etc. `deploy-vigil.sh` runs
# `sudo bash $DEST/…/check-system-files.sh --install`, which is fine when a human types it after a pull
# they initiated, and is a root-executes-freshly-pulled-repo-code path on a SCHEDULE. It fails both
# halves of the rule already written in tepna-restart.sh's header — a NOPASSWD grant must name something
# the granted user CANNOT rewrite, and must not be general-purpose — because `vigil` can rewrite
# /opt/tepna, and `--install` writes arbitrary repo bytes into /etc and /usr/local/lib, including the
# unit file and the granted helpers themselves. A compromise of the capture user would become root by
# waiting for the next tick.
#
# So: this automates only what fits through the ONE narrow grant that already exists (tepna-restart.sh,
# which names a single unit), and REPORTS everything whose blast radius is root. That still closes the
# first two events outright and makes the third visible — which is what was missing, since #914's drift
# was silent for eight days, not unfixable.
#
# 🟢 OWNER RULING 2026-10-12 — OPTION (A): drift now installs itself, through a SECOND grant that keeps
# the rule above. Step 4 calls tepna-sysfiles.sh, which is root-owned, reads nothing from this checkout
# but the commit it is on, and installs from a fresh clone of GitHub `main` at that commit. The updater
# still never passes `--install` to the checkout's own check-system-files.sh.
set -uo pipefail

REPO_DIR="${TEPNA_REPO_DIR:-/opt/tepna}"
STATUS_JSON="${TEPNA_STATUS_JSON:-/srv/tepna/captures/status.json}"
RESTART_SH="${TEPNA_RESTART_SH:-/usr/local/lib/tepna/tepna-restart.sh}"
SYSFILES_SH="${TEPNA_SYSFILES_SH:-/usr/local/lib/tepna/tepna-sysfiles.sh}"
# THE FOLD'S RUN MARKER. `deploy/tepna-fold.sh` writes its own PID here before it execs the fold, so
# the marker names the folding process itself. Step 2 reads it, because a pull moves the fold's
# compute closure. This stays a FILE and a /proc read: the updater reaches no privileged command, and
# the ban in test_vigil_update holds.
FOLD_RUN_MARK="${TEPNA_FOLD_RUN_MARK:-/srv/tepna/.tepna-fold-running}"
# The longest a marker may excuse a hold. The fold unit's own TimeoutStartSec is 9900 s, so a marker
# older than this names no live fold, whatever PID it carries.
FOLD_HOLD_MAX_S="${TEPNA_FOLD_HOLD_MAX_S:-10800}"
# WHAT THE RUNNING DAEMON IS ACTUALLY ON.
#
# 🔴 NOT /run — THIS SERVICE RUNS AS `vigil`, AND /run IS root-OWNED 0755.
# The first version of this line used /run/tepna-deployed-sha and reasoned about ProtectSystem=strict
# making /run read-only. That reasoning is TRUE OF THE CAPTURE DAEMON and irrelevant here:
# `tepna-update.service` has ProtectSystem=no and no sandbox at all. The real reason /run failed is far
# more ordinary — plain Unix permissions — and the effect was that the marker was never written, so the
# debt was never recorded and the deferred-restart fix was INERT. Measured on vigil 2026-08-30, on the
# very first deploy after it shipped:
#
#     /opt/tepna/capture-host/tepna-update.sh: line 209: /run/tepna-deployed-sha: Permission denied
#     WARN: could not record the deployed SHA at /run/tepna-deployed-sha
#
# It degraded safely — the warning fires and the script behaves as it did before — which is exactly why
# it could have gone unnoticed: nothing broke, a fix simply did not work.
#
# `/srv/tepna` is this service's own data root and is vigil-writable. The tradeoff is that the marker is
# now PERSISTENT rather than tmpfs, so it survives a reboot that the daemon also survived — costing at
# most ONE redundant restart into identical code, which `test_A_STALE_MARKER_FROM_AN_OUTSIDE_RESTART…`
# already bounds. A wrong restart that is bounded beats a fix that never runs.
#
# ⚠️ It must NOT live inside $REPO_DIR: §1's cleanliness check (`git status --porcelain`) would see it
# and refuse to update at all. That part of the original reasoning was right and still applies.
#
# HOW OFTEN THE DAEMON IS RESTARTED, AND BY WHOM — measured 2026-09-21 on vigil's journals over
# 2026-08-07 → 09-21 (45 days), read-only, closing residue 2026-09-06-capture-daemon-restarts-nightly,
# which recorded the rate (median 12.5 starts/night) and called the reason UNDETERMINED:
#   • 541 stops in 45 days = 12.0/night. 535 are CLEAN (`Deactivated successfully`); 6 are crashes
#     (`exit 1`, brought back by `Restart=always`, 5 s). The daemon never exits on its own — every clean
#     stop is an external SIGTERM, and every one arrives through `tepna-restart.sh` (`restart` ×502,
#     `radio` ×52, `deploy` ×168, `stop` ×39 in the sudo journal — the one narrow grant above).
#   • Attributed by each caller's OWN log: this updater 242 (`daemon restarted on …`, 45 %); the cron
#     watchdog 76 (33 daemon restarts + 43 `radio` resets, which restart the service too, 14 %); hands
#     14 (tty `systemctl`, 3 %). That leaves ~209 (38 %) reaching the helper from a caller that logs to
#     no unit — most likely the monitor page's apply/deploy button (`daemon_control` → helper), which
#     records nothing. So the diagnosis is: deploys dominate, the watchdog is second, and one restart
#     source is unattributable from the box's logs — which is a smaller defect than the row's
#     "undetermined", and the one that remains.
#   • What bounds it: the content gate (no restart for a docs-only delta) and the recording interlock
#     (defer while recording), so restarts land when the box is idle. Whether ~12 idle restarts a night
#     is acceptable — one per merge on a 50-merge day — is a cadence decision, not a defect here.
DEPLOYED_MARK="${TEPNA_DEPLOYED_MARK:-/srv/tepna/.tepna-deployed-sha}"
# The RUNNING daemon's own report of the sha it started on (`build_id.probe`, once at startup, served
# as `/api/version` `{"git": ...}`). This is the quantity the content gate actually wants — see step 5.
# A command, not a URL, so the test rig can stand in for the daemon the same way it stands in for
# systemctl; the default is the box's monitor on its config.example port.
VERSION_URL="${TEPNA_VERSION_URL:-http://127.0.0.1:8760/api/version}"
VERSION_FETCH="${TEPNA_VERSION_FETCH:-curl -fsS --max-time 3 $VERSION_URL}"
# CONSECUTIVE-FAILURE STATE — what makes a 9.3-hour outage look different from a blip.
#
# `systemctl status` shows `failed` identically for "failed once, the next tick recovered" and "failing
# every tick since Tuesday". Measured over 30 days of `journalctl -u tepna-update` (2026-08-18):
# 38 failure events against 300 success/defer, in consecutive runs of [30, 5, 3] — the longest spanning
# 2026-08-04 22:00:37 → 07:20:44, i.e. 9.3 hours in which the box could not update. Nobody noticed,
# because there was nothing to notice: every tick logged exactly what a single transient failure logs.
#
# Same directory and the same reasoning as DEPLOYED_MARK above — vigil-writable, NOT /run (root-owned
# 0755, which is what made the deployed-SHA marker inert), and NOT inside $REPO_DIR (§1's cleanliness
# check would see it and refuse to update at all).
FAIL_MARK="${TEPNA_FAIL_MARK:-/srv/tepna/.tepna-update-fails}"
# THE STREAK REACHES A PHONE (2026-11-03). The journal line above names a streak, and nobody reads the
# journal at night. From the SECOND failure in a row the EXIT trap sends one push alert through the
# daemon's own notifier config (`alerts.update_streak_main`), and one more when a run succeeds after it.
# ALERT_MARK exists while a failing-streak alert is out; it is written only on delivery (or alerts off),
# so a failed send retries on the next run. Derived from FAIL_MARK, so a test that isolates one
# isolates both.
ALERT_MARK="${TEPNA_UPDATE_ALERT_MARK:-$FAIL_MARK.alerted}"
# GIT'S CLEAN-UP (step 6). The limit fits in the 600 s of tepna-update.service after a fetch that stalls for
# 300 s. One full clean-up of a copy of this repository took 41 s on 4 cores of the rig (2026-12-26).
GC_LIMIT_S="${TEPNA_GC_LIMIT_S:-180}"
# After a clean-up that did not end well, wait this long. A stopped one leaves its half-written pack in the
# store, so a try each hour would fill the disk with them.
GC_WAIT_S="${TEPNA_GC_WAIT_S:-604800}"
GC_MARK="$FAIL_MARK.gc-failed"
# Why the last `--pending-only` tick held, so the reason is one line for each state and not one each 2 min.
PENDING_HOLD_MARK="$FAIL_MARK.pending-hold"
# THE PACKAGES OF THE DAEMON (2026-12-25, board #25616). This script merges code and installs no package,
# so a floor that moves in requirements.txt leaves the venv below it, and nothing on the box said so.
# FLOORS_MARK holds the set of packages and floors that the last DELIVERED alert named.
FLOORS_MARK="$FAIL_MARK.floors"
ALERT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ALERT_CONFIG="${TEPNA_CONFIG:-$ALERT_DIR/config.yaml}"
# The interpreter seam, as in tepna-report.sh: a test substitutes a recorder, so no test reaches a topic.
ALERT_PY="${TEPNA_PYTHON:-$ALERT_DIR/.venv/bin/python}"
# DEFERRAL STREAK — how long this box has been running code that is on disk but not loaded.
#
# `deferred` is this script WORKING, so it is INFO-level prose and must stay that way. What that line
# cannot say is "…and it has been saying this since Tuesday". Measured over a 13-day window
# (2026-08-18, VIGIL-AUTO-UPDATE-FOLLOWUPS §4): 17 closed streaks, median **8.27 h**, mean 12.72 h,
# max **70.09 h**, totalling 216.2 h = **68.6 %** of the window. Sixteen of the seventeen exceed 4 h.
#
# 🔴 THAT DISTRIBUTION IS WHY THE BAR IS 24 HOURS AND NOT "LONGER THAN USUAL". A bar near the median
# fires on the normal case: at 4 h it warns on 16 of 17 streaks, which is a warning that means nothing
# and teaches its reader to skip it. Deferring across ONE night is the interlock doing its job. A debt
# that outlives a whole DAY is a different statement — the box had an idle window and did not take it —
# and that is a fault rather than the mechanism working. The bar therefore comes from what the box does
# (a night is ~8-10 h; a day contains an idle window) and NOT from a percentile of the very
# distribution being judged, which would define "normal" as whatever is currently happening.
DEFER_MARK="${TEPNA_DEFER_MARK:-/srv/tepna/.tepna-update-defers}"
DEFER_WARN_HOURS="${TEPNA_DEFER_WARN_HOURS:-24}"
# A daemon-unit change that the daemon has not loaded. The content gate compares two COMMITS, so it cannot
# see this debt: the install can fail on the tick that merges and restarts, and work on a later tick with
# no code change. The daemon then kept its old unit settings and nothing said so. Present = owed.
DAEMON_UNIT_FILE="${TEPNA_DAEMON_UNIT_FILE:-/etc/systemd/system/tepna-capture.service}"
# Made by deploy/check-system-files.sh. While it is there, a restart would load the OLD unit again.
RELOAD_OWED_MARK="${TEPNA_RELOAD_OWED_MARK:-/usr/local/lib/tepna/.reload-owed-systemd}"
UNIT_OWED_MARK="${TEPNA_UNIT_OWED_MARK:-/srv/tepna/.tepna-update-unit-owed}"
# A recording that has not been heard from in this long means the DAEMON is gone, not that the box is
# idle — see the fail-safe in `recording_state`.
MAX_STATUS_AGE="${TEPNA_MAX_STATUS_AGE:-60}"
# ── A HELD BLE LINK IS NOT AN IDLE BOX (2026-10-11) ────────────────────────────────────────────────
# `recording_state` asks the DAEMON whether any device is recording. Measured on vigil 2026-10-11: at
# 12:00:45 hci2 held 2 LE central links (one AUTH ENCRYPT) while the daemon reported idle; at 12:01:06
# this updater logged "box is idle — restarting the daemon" and restarted it; at 12:01:45 one link
# remained and the daemon had a new pid. A restart drops every link, so a wearer's night is split into
# two file-sets across the seam — which is exactly the loss the night-is-the-recording work exists to
# stitch, newly manufactured by the updater.
#
# The two states are genuinely different and neither implies the other: a link can be up before a
# stream starts, through a reconnect, or for a shadow poll, and `recording` can be true with the link
# momentarily down. So this is a SECOND, INDEPENDENT interlock, read from the KERNEL rather than from
# any daemon's self-report — a daemon that is wrong about its own state is the case the first interlock
# cannot cover.
#
# sysfs names a radio `hciN` and each live connection `hciN:HANDLE`, so the link count is the number of
# entries carrying a colon. Kernel state only: no hcitool, no D-Bus, no bluetoothd — the interlock must
# not depend on the stack it is protecting.
BLE_SYSFS="${TEPNA_BLE_SYSFS:-/sys/class/bluetooth}"
# QUIET WINDOW, not an instantaneous read. A reconnect between two samples would otherwise look like an
# idle radio for the one second the updater happened to look. Pre-stated at 180 s: longer than the
# wearables' observed reconnect gap and far shorter than the deferral warning, so a genuinely empty
# radio still allows a restart within one timer tick.
BLE_QUIET_S="${TEPNA_BLE_QUIET_S:-180}"
BLE_SEEN_MARK="${TEPNA_BLE_SEEN_MARK:-/srv/tepna/.tepna-ble-last-link}"
BRANCH="${TEPNA_BRANCH:-main}"
# The privilege seam, named so a test can substitute it. `sudo -n` NEVER prompts: an unattended timer
# that blocks on a password is the 2026-07-30 failure wearing a different hat, so a missing grant must
# fail loudly and immediately rather than hang until the timeout.
read -r -a SUDO <<<"${TEPNA_SUDO:-sudo -n}"

say()  { printf '%s\n' "$*"; }
warn() { printf 'WARN: %s\n' "$*" >&2; }
die()  { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# --- consecutive-failure accounting (see FAIL_MARK) ---------------------------------------------
# 🔴 KEYED ON THE EXIT STATUS, NOT ON `die`. The foot of this script does `exit "$drifted"`, so a run
# can leave the unit `failed` without ever calling `die` — and that path, "cannot establish whether the
# box is recording", is precisely the one that can persist for a whole night. A counter hung off `die`
# would have counted every kind of failure except the longest-running kind.
#
# The marker holds `<count> <epoch of the FIRST failure in the streak>`. Malformed content reads as
# "no streak" rather than aborting the update: this is an observability aid, and it must never be the
# reason the box stops updating.
# shellcheck disable=SC2329  # reached through the EXIT trap below, which shellcheck's
# reachability analysis does not follow (nor into the calls this makes).
_streak_read() {
  local n first
  # 🔴 THE GUARD BELOW IS LOAD-BEARING, and `2>/dev/null` does NOT replace it. The shell performs the
  # `<` redirection BEFORE running `read`, so a missing file is the SHELL's failure, reported on the
  # shell's own stderr — which a redirect attached to the command cannot suppress. On a healthy box the
  # marker is absent on EVERY run (a success clears it), so the unguarded form logged
  # "No such file or directory" from this line on every successful tick, into the journal of the very
  # unit this counter exists to make legible. Observed on vigil 2026-09-03 20:25:05.
  [ -r "$FAIL_MARK" ] || { printf '0 0\n'; return; }
  read -r n first < "$FAIL_MARK" 2>/dev/null || { printf '0 0\n'; return; }
  case "$n"     in ''|*[!0-9]*) printf '0 0\n'; return ;; esac
  case "$first" in ''|*[!0-9]*) printf '0 0\n'; return ;; esac
  printf '%s %s\n' "$n" "$first"
}

# Timestamps are rendered in the box's LOCAL civil time on purpose: journalctl stamps its own lines the
# same way, and these lines exist to be read against them in one view. (The Clock Contract's floating-
# UTC rule governs recorded SIGNAL time, where a viewer's zone must not change what is displayed; this
# is an operator log line about this box, compared only against this box's own journal.)
# shellcheck disable=SC2329  # reached through the EXIT trap below, which shellcheck's
# reachability analysis does not follow (nor into the calls this makes).
_streak_stamp() { date -d "@$1" '+%F %T' 2>/dev/null || printf 'unknown'; }

# Send one update-streak alert: `lost|back <n> <first-epoch>`. Exit 0 = delivered or no alerting. Bounded
# by `timeout`, and every failure only warns: an alert must never be the reason the box stops updating.
# shellcheck disable=SC2329  # reached through the EXIT trap below, which shellcheck's
# reachability analysis does not follow (nor into the calls this makes).
_streak_alert() {
  local rc=0
  timeout 30 "$ALERT_PY" "$ALERT_DIR/alerts.py" update-streak "$ALERT_CONFIG" "$@" </dev/null >/dev/null 2>&1 || rc=$?
  [ "$rc" = 0 ] || warn "could not send the update-streak alert ($1, exit ${rc})"
  return "$rc"
}

# shellcheck disable=SC2329  # reached through the EXIT trap below, which shellcheck's
# reachability analysis does not follow (nor into the calls this makes).
_streak_finish() {
  local ec=$?
  local n first now elapsed h m
  read -r n first <<<"$(_streak_read)"
  now="$(date +%s)"
  elapsed=$(( now - first )); h=$(( elapsed / 3600 )); m=$(( (elapsed % 3600) / 60 ))

  # 🔴 EXIT 0 IS A RECOVERY ONLY WHEN THE FAILED WORK WAS TRIED AGAIN. A `--pending-only` tick skips steps
  # 1-4, a busy lock skips everything, and a held pull skips the merge; each one exits 0. The box runs a
  # pending tick every 2 minutes, so each hourly failure was "recovered" before the next one, the count
  # never got to 2, and the phone alert could not be sent (2 of 2 failures in the 30 days to 2026-12-24).
  if [ "$ec" = 0 ] && [ "$FULL_RUN" != 1 ]; then return 0; fi

  if [ "$ec" = 0 ]; then
    # The recovery line is the other half of the ask. A per-tick failure line can only say "again";
    # whoever reads the journal AFTER an outage needs to see how long it actually lasted, and by then
    # every failing tick is behind them.
    [ "$n" -gt 0 ] && say "recovered after ${n} consecutive failed run(s) spanning ${h}h${m}m — first failed at $(_streak_stamp "$first")"
    if [ -e "$ALERT_MARK" ]; then
      if _streak_alert back "$n" "$first"; then
        rm -f "$ALERT_MARK" 2>/dev/null || warn "could not clear the update-alert latch at $ALERT_MARK"
      fi
    fi
    rm -f "$FAIL_MARK" 2>/dev/null || warn "could not clear the failure streak at $FAIL_MARK"
    return 0
  fi

  n=$(( n + 1 ))
  if [ "$n" -le 1 ]; then first="$now"; h=0; m=0; fi
  printf '%s %s\n' "$n" "$first" > "$FAIL_MARK" 2>/dev/null \
    || warn "could not record the failure streak at $FAIL_MARK"
  # A FIRST failure reports nothing extra: it is already visible, and the distinction this exists to
  # draw does not exist yet. From the second onward the streak is named, so the line answers "since
  # when" and not merely "again".
  [ "$n" -gt 1 ] && warn "this is failure ${n} IN A ROW, spanning ${h}h${m}m — first failed at $(_streak_stamp "$first")"
  if [ "$n" -gt 1 ] && [ ! -e "$ALERT_MARK" ]; then
    if _streak_alert lost "$n" "$first"; then
      : > "$ALERT_MARK" 2>/dev/null || warn "could not record the update-alert latch at $ALERT_MARK"
    fi
  fi
  return 0
}

# --- the packages of the daemon against their floors --------------------------------------------
# It INSTALLS NOTHING: a package change under a daemon that records is the decision of the operator. It
# reads, it logs, and it sends one alert for each set. It runs on every hourly tick, not after a merge
# only: a box that is below a floor already gets no new merge that would report it. A `--pending-only`
# tick leaves it alone, because that tick runs each 2 minutes and is silent when nothing is owed.
# shellcheck disable=SC2329  # reached through the EXIT trap below
_floors_check() {
  [ "$FLOORS_DUE" = 1 ] || return 0
  local out line rest rc=0 key="" detail="" met=0
  out="$(timeout -k 5 20 "$ALERT_PY" "$ALERT_DIR/devfloors.py" --runtime </dev/null 2>/dev/null)" || rc=$?
  case "$rc" in
    0) ;;
    124|137) warn "packages NOT COMPARED with requirements.txt — no answer in 20 s"; return 0 ;;
    126|127) warn "packages NOT COMPARED with requirements.txt — cannot run $ALERT_PY"; return 0 ;;
    *) warn "packages NOT COMPARED with requirements.txt — devfloors.py ended with exit ${rc}"; return 0 ;;
  esac
  while IFS= read -r line; do
    case "$line" in
      "runtime-floors=MET "*) met=1 ;;
      "runtime-floors=NOT_COMPARED "*)
        warn "packages NOT COMPARED with requirements.txt — ${line#runtime-floors=NOT_COMPARED }" ;;
      "runtime-floors=BELOW "?*" "?*)
        rest="${line#runtime-floors=BELOW }"
        key="${rest%% *}"
        detail="${rest#* }" ;;
      *) warn "packages NOT COMPARED with requirements.txt — the answer does not parse"; return 0 ;;
    esac
  done <<< "$out"
  if [ -z "$key" ]; then
    # `NOT_COMPARED` alone keeps the latch: it is no evidence that somebody installed the packages.
    [ "$met" = 0 ] || rm -f "$FLOORS_MARK" 2>/dev/null || true
    return 0
  fi
  # Text for the operator, never run here. It is apart from its argument because a test bans the coreutils
  # `install` with an option in this file: that one is a privileged write outside the seam.
  local by_hand="$ALERT_PY -m pip install"
  warn "packages below requirements.txt: ${detail}. This script installs none. With no recording open: ${by_hand} -r $ALERT_DIR/requirements.txt, then restart the daemon"
  [ "$(cat "$FLOORS_MARK" 2>/dev/null)" != "$key" ] || return 0
  # The latch text goes to disk BEFORE the send and gets its name AFTER the delivery. With no place to
  # keep a latch, each hourly tick would send the alert again.
  if ! ( printf '%s\n' "$key" > "$FLOORS_MARK.new" ) 2>/dev/null; then
    warn "could not record the package-floor latch at $FLOORS_MARK — this run sends no alert"
    return 0
  fi
  rc=0
  timeout -k 5 30 "$ALERT_PY" "$ALERT_DIR/alerts.py" package-floors "$ALERT_CONFIG" "$detail" </dev/null >/dev/null 2>&1 || rc=$?
  case "$rc" in
    0) mv -f "$FLOORS_MARK.new" "$FLOORS_MARK" 2>/dev/null || warn "could not record the package-floor latch at $FLOORS_MARK" ;;
    4) rm -f "$FLOORS_MARK.new" ;;   # no alerting on this box: nobody was told, so no latch
    *) rm -f "$FLOORS_MARK.new"; warn "could not send the package-floor alert (exit ${rc})" ;;
  esac
  return 0
}

# Installed before the MODE check, so every nonzero exit counts — including a hand-typed usage error.
# That can only ever OVER-count, and over-counting is the safe direction: the failure being fixed is an
# outage that reported nothing at all, and the very next successful run clears the marker.
FULL_RUN=0   # set to 1 only at the end of steps 1-4; see _streak_finish
# 🔴 A RUN THAT SYSTEMD STOPS IS A FAILED RUN (2026-12-26, board #26681). Without this line bash runs the
# EXIT trap on SIGTERM with the `$?` of the last command that ENDED, which is 0 by chance of the line
# before. A fetch that hung to `TimeoutStartSec` then counted as no failure, and a restart that hung sent
# the "recovered" alert. systemd signals the whole control group, so the child ends and this trap runs.
trap 'exit 143' TERM
# `_streak_finish` stays first: it reads the exit status. The subshell and the `|| true` keep every fault
# of the floor check, an unset variable included, away from the exit status of this script.
FLOORS_DUE=0   # set to 1 once an hourly or an operator run holds the lock; see _floors_check
trap '_streak_finish; ( _floors_check ) || true' EXIT

# --- the DEFERRAL streak ------------------------------------------------------------------------
# The same marker shape and the same failure-tolerance as the failure streak above: `<count> <epoch of
# the FIRST deferral in the streak>`, and malformed content reads as "no streak" rather than aborting.
# This is an observability aid and must never be the reason the box stops updating.
_defer_read() {
  local n first
  # The `[ -r ]` guard is load-bearing for the reason spelled out at `_streak_read`: the shell performs
  # the `<` redirection before running `read`, so a missing file is the SHELL's error on the SHELL's
  # stderr, which `2>/dev/null` on the command cannot suppress. On a box that is not deferring, this
  # marker is absent on every run.
  [ -r "$DEFER_MARK" ] || { printf '0 0\n'; return; }
  read -r n first < "$DEFER_MARK" 2>/dev/null || { printf '0 0\n'; return; }
  case "$n"     in ''|*[!0-9]*) printf '0 0\n'; return ;; esac
  case "$first" in ''|*[!0-9]*) printf '0 0\n'; return ;; esac
  printf '%s %s\n' "$n" "$first"
}

# Called from every deferral branch. Counts the tick, and escalates to WARN only once the debt has
# outlived $DEFER_WARN_HOURS — see the bar's derivation at DEFER_MARK.
_defer_note() {
  local n first now elapsed h m
  read -r n first <<<"$(_defer_read)"
  now="$(date +%s)"
  n=$(( n + 1 ))
  # A first deferral starts the clock HERE. Reusing a stale `first` from a cleared streak would date
  # the debt to a night that is already paid for, which over-states every subsequent line.
  [ "$n" -le 1 ] && first="$now"
  printf '%s %s\n' "$n" "$first" > "$DEFER_MARK" 2>/dev/null \
    || warn "could not record the deferral streak at $DEFER_MARK"
  elapsed=$(( now - first )); h=$(( elapsed / 3600 )); m=$(( (elapsed % 3600) / 60 ))
  # Below the bar this stays silent: the deferral line itself has already been printed by the caller,
  # and adding "for 3h20m" to a normal night is noise, not signal.
  if [ "$h" -ge "$DEFER_WARN_HOURS" ]; then
    warn "the daemon has been running code that is on disk but NOT LOADED for ${h}h${m}m across ${n} deferral(s) — first deferred at $(_streak_stamp "$first"); a debt older than ${DEFER_WARN_HOURS}h means an idle window was available and not taken"
  fi
}

# Called when the debt is paid — by a restart, or by the §5b content gate proving it redundant. Prints
# the span, because whoever reads the journal AFTER the fact needs the duration and by then every
# deferring tick is behind them. Silent when there was no streak, so a healthy box says nothing.
_defer_clear() {
  local n first now elapsed h m
  read -r n first <<<"$(_defer_read)"
  [ "$n" -gt 0 ] || return 0
  now="$(date +%s)"
  elapsed=$(( now - first )); h=$(( elapsed / 3600 )); m=$(( (elapsed % 3600) / 60 ))
  say "the deferral streak is over: ${n} deferral(s) spanning ${h}h${m}m — first deferred at $(_streak_stamp "$first")"
  rm -f "$DEFER_MARK" 2>/dev/null || warn "could not clear the deferral streak at $DEFER_MARK"
}

# --- the restart MODE -------------------------------------------------------------------------
# The timer passes nothing and gets the original behaviour. The two explicit modes exist for the
# monitor's "Deploy now" button, which needs the two things a timer never does: to SEE the report
# (so it runs --no-restart and hands the decision back to the operator), and to be able to override
# the recording interlock deliberately (--force-restart) rather than wait up to an hour.
#
# ⚠️ `--no-restart` IS THE BUTTON'S DEFAULT MODE, and that is the point. This script restarts the
# daemon when the box is idle — which would kill the web server serving the button's response, so a
# deploy that WORKED would present as a dropped connection. Reporting "a restart is owed" and letting
# the operator press Restart is two clicks that never lie about what happened.
#
# ⏱️ `--pending-only` IS THE PATIENT CASE (VIGIL-AUTO-UPDATE-FOLLOWUPS §4, owner-ordered 2026-09-07).
# `--force-restart` covers the impatient operator; nothing covered the box that merged at 23:50 and
# then waited for a 30-minute tick to re-ask a question whose answer changed the moment the last
# device stopped. Measured cost of that wait: median **8.27 h** of running on-disk-but-not-loaded
# code, 68.6 % of a 13-day window, 16 of 17 streaks over four hours.
#
# It runs the SAME step 5 as every other mode — same interlock, same content gate, same fail-safes —
# and skips only steps 1-4. That is what makes it safe to put on a two-minute timer: **no fetch, no
# merge, no network**. It reads the marker and the local HEAD, and when they agree it exits silently,
# which is the state a healthy box is in almost all of the time. There is no second copy of the
# restart decision to drift out of sync with this one.
MODE="${1-auto}"
case "$MODE" in
  auto|--no-restart|--force-restart|--pending-only) ;;
  *) die "usage: $0 [--no-restart|--force-restart|--pending-only]" ;;
esac

# --- ONE RUN AT A TIME ---------------------------------------------------------------------------
# 🔴 THE LOCK IS TAKEN BEFORE THE MARKER IS READ, AND THAT ORDER IS THE WHOLE POINT. Two runs can now
# overlap for the first time — the hourly `auto` tick and the two-minute `--pending-only` one — and the
# restart decision is read-then-act on `$DEPLOYED_MARK`. Without a lock both read the OLD marker, both
# conclude a restart is owed, and both restart: the daemon's BLE links drop TWICE, bonding re-runs
# twice, for one debt. Locking after the read would not help, because by then both have already decided.
#
# `-n`, not a wait: whoever holds it is doing the same job, so the loser has nothing to add. A losing
# `--pending-only` run is SILENT (the next tick is two minutes away and the debt is unchanged); a
# losing `auto` run says so once, because an hour is long enough that a reader should know why a tick
# produced nothing.
#
# Same directory and the same reasoning as the markers — vigil-writable, not /run (root-owned 0755,
# which is what made the deployed-SHA marker inert), not inside $REPO_DIR (§1's cleanliness check).
# It DEGRADES OPEN: no flock binary, or a lock file that cannot be created, and the run proceeds
# exactly as it did before this existed. That is deliberate — a box that cannot lock must still be able
# to finish a deploy, and the failure this guards against costs a reconnect, not a night.
#
# ⚠️ THE SUBSHELL AROUND THE PROBE IS LOAD-BEARING, and this file already says why 150 lines up: the
# shell performs a redirection BEFORE running the command, so an unwritable path is the SHELL's failure
# on the SHELL's own stderr, which a `2>/dev/null` attached to that command cannot suppress. Written
# the obvious way, every run on a box without /srv/tepna printed
# `tepna-update.sh: line 260: /srv/tepna/.tepna-update.lock: No such file or directory` — into the
# journal of the unit this lock exists to keep quiet. Redirecting the SUBSHELL catches it, because the
# redirect then belongs to the subshell rather than to the failing command inside it. Caught by
# `test_pending_only_with_NOTHING_OWED_is_silent_and_costs_nothing`, which is the test whose entire
# subject is that this path prints nothing.
LOCK_FILE="${TEPNA_LOCK_FILE:-/srv/tepna/.tepna-update.lock}"
if command -v flock >/dev/null 2>&1 && ( : > "$LOCK_FILE" ) 2>/dev/null && exec 9>"$LOCK_FILE"; then
  if ! flock -n 9; then
    [ "$MODE" = --pending-only ] || say "another tepna-update run holds the lock — skipping this tick"
    exit 0
  fi
fi
[ "$MODE" = --pending-only ] || FLOORS_DUE=1

# --- the fold interlock ------------------------------------------------------------------------
# 🔴 A PULL UNDER A RUNNING FOLD VOIDS THE NIGHTS IT ALREADY STAMPED (measured 2026-12-02).
#
# `tools/trio-batch.mjs` stamps each night with `CODE_DIGEST`, an sha16 over its 13 compute modules.
# It re-reads that digest per night, so a checkout that moves mid-run gives the nights after the seam
# different numbers. The fold detects that and refuses to start a further night, which is right under
# §∅ and expensive: on 2026-12-02 the 10:09 run reached 4 of 58 planned nights, printed
# `⊘ STOPPED : code-split` on 2026-11-28 and exited 3, with 54 nights never examined. The deploy that
# split it was this updater's own hourly pull.
#
# So the pull waits. `TimeoutStartSec` on the fold unit bounds the wait at 2 h 45 min, and the hourly
# timer pulls at the next tick. A deferral costs deploy latency inside the daytime dead zone; a split
# costs a whole fold pass.
#
# ⚠️ THE GUARD HOLDS THE PULL ONLY. The restart interlock below keeps its own counter for code that
# sits on disk unloaded, and this branch adds nothing to that debt, because it puts no new code on
# disk. No marker reads as NO FOLD: a box that never folds must still deploy, and the fold's own
# code-split guard remains the backstop.
#
# THREE THINGS MUST AGREE before a hold, because a hold stops a deploy:
#   1 · the marker exists and carries a PID,
#   2 · that PID is alive, and its `/proc` cmdline still names `trio-batch` when the kernel shows one,
#   3 · the marker is younger than FOLD_HOLD_MAX_S.
# The wrapper `exec`s the fold, so the PID survives into the node process and no trap removes the
# marker at the end. A stale marker therefore outlives its run by design, and conditions 2 and 3 are
# what stop it from holding deploys for ever — a reused PID needs the age bound, and a dead PID needs
# neither.
fold_running() {
  local pid age mtime now cmd
  [ -r "$FOLD_RUN_MARK" ] || return 1
  read -r pid < "$FOLD_RUN_MARK" 2>/dev/null || return 1
  case "$pid" in '' | *[!0-9]*) return 1 ;; esac
  [ -d "/proc/$pid" ] || return 1
  if cmd="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null)"; then
    case "$cmd" in *trio-batch*) ;; *) return 1 ;; esac
  fi
  mtime="$(stat -c %Y "$FOLD_RUN_MARK" 2>/dev/null || echo 0)"
  case "$mtime" in '' | *[!0-9]*) return 1 ;; esac
  now="$(date +%s)"
  age=$((now - mtime))
  [ "$age" -le "$FOLD_HOLD_MAX_S" ] || return 1
  return 0
}

# --- the recording interlock -------------------------------------------------------------------
# Prints one of: recording | harvesting | pulling | idle | unknown:<why>
#
# EVERY non-answer is `unknown`, and `unknown` blocks the restart. A missing, stale, truncated or
# unparseable status.json is not evidence of an idle box; it is the absence of evidence, and the cost of
# being wrong is a destroyed night against the benefit of waiting one hour. `capture.py` rewrites this
# file every 10 s unconditionally (not on the alert interval, which is optional), so `stale` really does
# mean the daemon is not running — and a daemon that is not running is one whose state we cannot see.
ble_link_count() {
  # Entries like `hci2:3585` are connections; `hci2` alone is the radio. Counted across EVERY radio,
  # because the wearables are not guaranteed to land on one. An unreadable sysfs prints no number and
  # the caller treats that as unknown — never as zero, which would read as "no links" and restart.
  [ -d "$BLE_SYSFS" ] || return 1
  local n
  n=$(find "$BLE_SYSFS" -maxdepth 1 -name 'hci*:*' 2>/dev/null | wc -l) || return 1
  printf '%s\n' "$n"
}

# ── A DEVICE ON ITS CHARGER IS NOT A WEARER'S NIGHT (2026-10-18) ─────────────────────────────────────
# The O2Ring and the Verity keep their link up while they sit on the charger, all day. Every link
# counted, so the box never read idle: on 2026-10-17 this updater deferred 194 times over 6h32m
# (13:36 -> 20:06, `links:1`) with no device recording. The restart guard in webmon.py already
# ignores a charging device (a charging device cannot be on a body); this interlock did not.
#
# sysfs names no peer for a link, so the excuse is a COUNT: one link per device that the daemon
# reports as connected, on its charger and not recording. `charging` must be exactly `true` — a
# `null` is no claim (§∅) and excuses nothing. A link beyond that count still defers. Any doubt
# about status.json prints 0, which excuses nothing. `recording_state` has already required a
# fresh status.json before this runs.
charger_link_count() {
  python3 - "$STATUS_JSON" <<'PY' 2>/dev/null || echo 0
import json, sys
try:
    with open(sys.argv[1]) as f:
        devs = json.load(f).get("devices")
except Exception:
    devs = None
if not isinstance(devs, dict):
    print(0)
    sys.exit(0)
print(sum(1 for v in devs.values() if isinstance(v, dict) and v.get("connected") is True
          and v.get("charging") is True and v.get("recording") is not True))
PY
}

ble_quiet_state() {
  # Prints: quiet | quiet:<why> | links:N | unknown:<why>. The mark file carries the last time links
  # were SEEN, so a link that drops seconds before the timer fires still blocks the restart for the
  # quiet window. A link excused by `charger_link_count` is not SEEN: it neither defers nor arms it.
  local n c now seen
  n="$(ble_link_count)" || { echo "unknown:cannot read $BLE_SYSFS"; return; }
  c="$(charger_link_count)"
  case "$c" in '' | *[!0-9]*) c=0 ;; esac
  now=$(date +%s)
  if [ "$n" -gt "$c" ]; then
    printf '%s\n' "$now" > "$BLE_SEEN_MARK" 2>/dev/null || true
    if [ "$c" -gt 0 ]; then
      echo "links:$n, of which $c held by a device on its charger"
    else
      echo "links:$n"
    fi
    return
  fi
  seen=$(cat "$BLE_SEEN_MARK" 2>/dev/null || echo 0)
  case "$seen" in '' | *[!0-9]*) seen=0 ;; esac
  if [ "$seen" -gt 0 ] && [ $((now - seen)) -lt "$BLE_QUIET_S" ]; then
    echo "links:0 within ${BLE_QUIET_S}s of the last link ($((now - seen))s ago)"
    return
  fi
  if [ "$n" -gt 0 ]; then
    echo "quiet:links:$n, each held by a device on its charger"
  else
    echo quiet
  fi
}

recording_state() {
  [ -r "$STATUS_JSON" ] || { echo "unknown:no status.json at $STATUS_JSON"; return; }
  TEPNA_MAX_STATUS_AGE="$MAX_STATUS_AGE" python3 - "$STATUS_JSON" <<'PY' 2>/dev/null || echo "unknown:status.json unreadable or malformed"
import json, os, sys, time
p = sys.argv[1]
with open(p) as f:
    d = json.load(f)
age = time.time() - os.path.getmtime(p)
limit = float(os.environ["TEPNA_MAX_STATUS_AGE"])
if age > limit:
    print("unknown:status.json is %.0fs old (> %.0fs) — the daemon is not writing it" % (age, limit))
    sys.exit(0)
devs = d.get("devices")
if not isinstance(devs, dict):
    print("unknown:status.json has no devices map")
    sys.exit(0)
# The top-level flag is what capture.py publishes; the per-device map is the cross-check. Requiring the
# key to be PRESENT is deliberate — an older daemon that predates it must read as unknown, not idle.
missing = [n for n, v in devs.items() if not isinstance(v, dict) or "recording" not in v]
if missing or "recording" not in d:
    print("unknown:this daemon does not publish `recording` (%d device(s)) — deploy the capture fix first"
          % len(missing))
    sys.exit(0)
live = [n for n, v in devs.items() if v.get("recording")]
if live or d.get("recording"):
    print("recording")
    sys.exit(0)
# A CPAP HARVEST IS ALSO WORK IN FLIGHT, and restarting through one is not free. Measured on the box
# 2026-09-06: the post-therapy harvest was armed at 07:31:02, THIS updater restarted the daemon at
# 07:32:50 (a deploy — 127 restarts in six days, every one a clean exit, median 18/day), and the card
# was not read until the 13:00 window, 5.5 h later. A harvest completes in 16-23 s, so deferring costs
# at most one tick of an hourly timer; interrupting one cost five and a half hours of therapy data.
#
# ⚠️ TWO KINDS OF ABSENCE, and they get OPPOSITE answers — the distinction is the whole care here.
#   · no `cpap` block at all  -> `idle`. There is no CPAP subsystem reporting, so there is no harvest to
#     interrupt. Blocking here would refuse every restart forever on a box with no CPAP configured, and
#     `tepna-restart.sh`'s own header names that failure by name: "a guard that is usually wrong is worse
#     than an honest absence".
#   · a `cpap` block WITHOUT `state` -> `unknown`, which blocks. That is a daemon that HAS the subsystem
#     and predates the field, so its silence is ignorance rather than quiet — the same reasoning the
#     `recording` check above applies to its own key.
cp = d.get("cpap")
if cp is not None and not isinstance(cp, dict):
    print("unknown:status.json `cpap` is not an object")
    sys.exit(0)
if isinstance(cp, dict):
    if "state" not in cp:
        print("unknown:this daemon does not publish `cpap.state` — deploy the capture fix first")
        sys.exit(0)
    if cp.get("state") == "running":
        print("harvesting")
        sys.exit(0)
# A RING .dat PULL IS ALSO WORK IN FLIGHT, and it is the one this guard was missing. `oxy_lifecycle`
# publishes `pulling` (the autopull owns the link) and `paused_for_pull` (a stored-session pull does),
# and NEITHER was a deferral condition — so the box read `idle` through a transactional sync and a
# restart could land mid-transfer.
#
# ⚠️ WHY THIS BECAME LIKELY RATHER THAN MERELY POSSIBLE. The doff does two things at once: it ends the
# recording (so the box turns idle) and it TRIGGERS the not-worn auto-pull. With the hourly timer alone
# the restart landed in that window about one tick in thirty; with `tepna-update-pending.timer` enabled
# (2026-09-12) it fires ~2 min after idle, which is squarely inside a pull that starts ~60-80 s after
# the doff settle. The defect predates the timer; the timer is what made it routine.
#
# The cost is bounded rather than fatal, and that is why this is a deferral and not an alarm:
# `oxy_transfer.resume_strategy` runs with `allow_resume=False`, so an interrupted transfer discards its
# partial bytes and re-serves from the start. Nothing is corrupted — a harvest is wasted and retried.
#
# ⚠️ ABSENCE IS `idle` HERE, WHICH IS THE OPPOSITE OF THE `cpap.state` RULE ABOVE, deliberately.
# `oxy_lifecycle` is a RING field: the Polars and the Coospo never publish it, so requiring it to be
# present would make every non-ring device read `unknown` and refuse restarts forever on a box with no
# O2Ring. A missing field here is a device without the subsystem, not a daemon hiding its state — the
# same judgement `cpap`'s "no block at all -> idle" arm makes, for the same reason.
_PULL_STATES = ("pulling", "paused_for_pull")
pulling = [n for n, v in devs.items()
           if isinstance(v, dict) and v.get("oxy_lifecycle") in _PULL_STATES]
if pulling:
    print("pulling")
    sys.exit(0)
print("idle")
PY
}

# --- 0 · the PATIENT path: is a restart outstanding right now? ----------------------------------
# `--pending-only` exists to be run often, so its cheap exit is the whole design. It answers one
# question from two local reads — no fetch, no merge, no `check-system-files.sh` — and on a box with
# nothing owed it prints nothing and exits 0.
#
# 🔴 IT MUST NOT SPEAK WHEN THERE IS NOTHING TO SAY. At a two-minute cadence a single line per tick is
# 720 lines a day in the journal of the unit whose legibility §4 is about; the failure counter's own
# "a first failure reports nothing extra" rule, applied to a much faster clock.
#
# ⚠️ THAT SILENCE NEEDS NO CODE HERE, and an earlier version of this block had some: an explicit
# "marker equals HEAD, exit 0" short-circuit. It was redundant — step 5 already answers `restart_owed=0`
# with `:` and says nothing — and being redundant it was UNKILLABLE: replacing its condition with
# `false` left all 72 tests green, because the path it skipped is silent too. Deleted rather than
# excused, for the same reason the divide-by-one went. The mode's cheapness comes from skipping steps
# 1-4, which is where the fetch and the merge are; the short-circuit saved a few lines of arithmetic.
#
# The debt comes from step 5, which asks the running process first (`/api/version`) and the marker only
# when it does not answer. Nothing is fetched, so `before` and `after` are the same local HEAD. With no
# answer and no marker, this mode has nothing to act on, and step 5 does exactly nothing, silently.
#
# 🔴 SO THIS MODE CAN DISCOVER A DEBT, and it must not take one that the full run refuses (2026-12-26,
# board #26681). This comment said that it only closes a debt the ordinary tick RECORDED. That was true
# while the marker was the one source. With the process as a source, any HEAD that is not the daemon's sha
# is a debt: a branch that somebody checked out by hand was live two minutes after the full run had
# refused to touch it. So the two conditions of step 1 hold here too. The full run is the one that goes
# red for them; this tick says why it holds, once for each state, and exits 0.
pending_hold_reason() {
  # Prints the reason to hold, or nothing. `--no-optional-locks`: a look each 2 minutes must not take the
  # index lock from a merge. A tree that git cannot read is not a clean tree.
  local on tree
  on="$(git -C "$REPO_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null)"
  [ "$on" = "$BRANCH" ] || { printf "the checkout is on '%s', not '%s'\n" "$on" "$BRANCH"; return; }
  tree="$(git --no-optional-locks -C "$REPO_DIR" status --porcelain 2>/dev/null)" \
    || { printf 'git cannot read the state of the checkout\n'; return; }
  [ -z "$tree" ] || printf 'the checkout has uncommitted changes\n'
}

if [ "$MODE" = --pending-only ]; then
  [ -d "$REPO_DIR/.git" ] || die "no git checkout at $REPO_DIR"
  before="$(git -C "$REPO_DIR" rev-parse HEAD 2>/dev/null)" || die "cannot read HEAD at $REPO_DIR"
  hold="$(pending_hold_reason)"
  if [ -n "$hold" ]; then
    # Said only when the reason is recorded: with no mark this would be one line each 2 minutes, and the
    # full run is red for the same reason and names it each hour.
    if [ "$(cat "$PENDING_HOLD_MARK" 2>/dev/null)" != "$hold" ] \
      && ( printf '%s\n' "$hold" > "$PENDING_HOLD_MARK" ) 2>/dev/null; then
      say "no restart from this tick — ${hold}"
    fi
    exit 0
  fi
  rm -f "$PENDING_HOLD_MARK" 2>/dev/null
  unit_owed=0
  after="$before"                      # nothing is fetched in this mode; disk is where it already was
  drifted=0
else

# --- 1 · never clobber work done on the box ----------------------------------------------------
[ -d "$REPO_DIR/.git" ] || die "no git checkout at $REPO_DIR"
# Measure the TREE, not the ref (CLAUDE.md §2b — a ref comparison read 0 while the tree was 214 files
# stale, and it answers a different question than the one being asked).
dirty="$(git -C "$REPO_DIR" status --porcelain 2>/dev/null)"
[ -z "$dirty" ] || die "$REPO_DIR has uncommitted changes — refusing to touch it:
$dirty"
on="$(git -C "$REPO_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null)"
[ "$on" = "$BRANCH" ] || die "$REPO_DIR is on '$on', not '$BRANCH' — refusing to update"

# --- 2 · fast-forward only ---------------------------------------------------------------------
before="$(git -C "$REPO_DIR" rev-parse HEAD)"
# `maintenance.auto=false` on both git calls that move the checkout: each one starts git's clean-up as a
# DETACHED process, and systemd kills what is left in the control group when this script ends. A store of
# 12,009 loose objects stayed at 12,009 after two runs (2026-12-26, board #26681). Step 6 does it instead.
git -C "$REPO_DIR" -c maintenance.auto=false fetch -q origin "$BRANCH" || die "fetch failed"
# Git cleans its store after a fetch, and a lock that a dead clean-up left makes it skip that with no
# message. On the box one lock from August let loose objects grow to 10.9 GiB by December. This names the
# lock and removes nothing: a deletion on the box is the owner's.
gc_lock="$REPO_DIR/.git/gc.pid.lock"
if [ -n "$(find "$gc_lock" -mmin +1440 2>/dev/null)" ]; then
  warn "$gc_lock is older than one day, so git does not clean its store. Remove it when no git process runs."
fi
target="$(git -C "$REPO_DIR" rev-parse "origin/$BRANCH" 2>/dev/null)" || die "cannot read origin/$BRANCH at $REPO_DIR"
# The fold interlock reads the fetched target, never the merge's outcome: the question is whether this
# tick WOULD move the checkout, and only a real delta is worth a deferral.
held_for_fold=0
if [ "$before" != "$target" ] && fold_running; then
  held_for_fold=1
else
  # --ff-only, never merge or reset: this must be incapable of inventing a tree that exists nowhere else.
  git -C "$REPO_DIR" -c maintenance.auto=false merge -q --ff-only "origin/$BRANCH" || die "not a fast-forward — $REPO_DIR has diverged from origin/$BRANCH"
fi
after="$(git -C "$REPO_DIR" rev-parse HEAD)"

drifted=0
if [ "$held_for_fold" = 1 ]; then
  say "held ${target:0:12} off disk — a fold is running, and a pull voids every night it stamped; the next tick pulls"
elif [ "$before" = "$after" ]; then
  say "up to date at ${after:0:12} — nothing to do"
else
  say "updated ${before:0:12} → ${after:0:12}"
fi

# --- 3 · a git pull is only HALF a deploy: the bundles are served separately ------------------
# Keyed on the STATE of the served tree, not on whether THIS run moved the ref. Two units fast-forward
# this checkout — this one and `tepna-sync-main` (tools/sync-main.sh) — and when the other wins the
# hour this tick reads "up to date — nothing to do" while the served tree is exactly as stale as before
# (measured 2026-09-21 10:01/10:02: sync-main moved 7220e686 → abbbf15d one minute before the tick, the
# tick found nothing to do, and 30 of 35 served bundles stayed stale under a fixed guard). So: ask
# `sync-apps.sh --check` every tick, and sync only when it reports drift. `--check` is a hash compare
# (cheap, read-only) and exits non-zero on any stale/missing bundle.
# `-f`, NOT `-x`: the script is run through `bash`, so its mode is irrelevant to execution — and it
# was committed 0644, so an `-x` guard here SKIPPED this step on every automatic deploy from the
# day it was written (measured 2026-09-21: 29 of 34 served bundles stale, `sync-apps --check` red,
# while every tick logged "updated a → b" and the daemon restarted). The exec-bit gate in
# test_vigil_update covers systemd's execve; a bash-invoked script needs the opposite guard, and a
# guard that can silently drop half a deploy is not a guard.
if [ -f "$REPO_DIR/capture-host/deploy/sync-apps.sh" ]; then
  if ! bash "$REPO_DIR/capture-host/deploy/sync-apps.sh" --check >/dev/null 2>&1; then
    say "served bundles differ from ${after:0:12} — syncing"
    bash "$REPO_DIR/capture-host/deploy/sync-apps.sh" || { warn "bundle sync FAILED — the served apps are now older than the code"; drifted=1; }
  fi
else
  warn "deploy/sync-apps.sh is absent from $REPO_DIR — the served apps were NOT checked"
fi

# --- 4 · /etc + root-helper drift: install it FROM GITHUB through the helper, else report it ----
# Runs on every tick, not only after a move: #914's drift appeared without this checkout changing at all.
# The checkout's checker only DETECTS (never `--install`). The fix goes through $SYSFILES_SH, which
# installs from a clone of `main` at this checkout's commit (owner ruling 2026-10-12, see the header).
# The run fails only when drift REMAINS: the helper is absent, it refused, or its own re-check failed.
unit_owed=0
if [ -f "$REPO_DIR/capture-host/deploy/check-system-files.sh" ]; then   # -f, not -x: run via bash (see step 3)
  if ! out="$(bash "$REPO_DIR/capture-host/deploy/check-system-files.sh" 2>&1)"; then
    unit_was="$(sha256sum "$DAEMON_UNIT_FILE" 2>/dev/null)"
    if [ ! -f "$SYSFILES_SH" ]; then
      drifted=1
      warn "/etc or /usr/local/lib drift, and $SYSFILES_SH is not installed — a HUMAN must run check-system-files.sh --install:"
      printf '%s\n' "$out" >&2
    elif fix="$("${SUDO[@]}" "$SYSFILES_SH" install 2>&1)"; then
      say "/etc or /usr/local/lib drift — installed from GitHub by $SYSFILES_SH:"
      printf '%s\n' "$fix"
    elif [ "$?" = 3 ]; then
      # The mark of the owed reload stays, so the next tick is red too and tries the reload again.
      drifted=1
      warn "$SYSFILES_SH installed the new files and a reload FAILED — the next tick tries it again, and a HUMAN must act if it stays:"
      printf '%s\n' "$fix" >&2
    else
      drifted=1
      warn "/etc or /usr/local/lib drift, and $SYSFILES_SH did not clear it — a HUMAN must run check-system-files.sh --install:"
      printf '%s\n' "$out" "--- $SYSFILES_SH install:" "$fix" >&2
    fi
    # Read from the FILE, not from the helper's exit: a helper that failed can still have written the unit.
    if [ "$(sha256sum "$DAEMON_UNIT_FILE" 2>/dev/null)" != "$unit_was" ]; then
      unit_owed=1
      : > "$UNIT_OWED_MARK" 2>/dev/null || warn "could not record the owed unit restart at $UNIT_OWED_MARK"
    fi
  fi
else
  warn "deploy/check-system-files.sh is absent from $REPO_DIR — /etc and the root helpers were NOT checked"
fi

[ "$held_for_fold" = 1 ] || FULL_RUN=1
fi   # end of the non---pending-only path (steps 1-4)
[ -e "$UNIT_OWED_MARK" ] && unit_owed=1

# --- 5 · restart, but only into an idle box ----------------------------------------------------
# 🔴 "RESTART OWED" IS A STATE, NOT AN EVENT, AND THIS LINE USED TO TEST FOR THE EVENT.
# `before = after` means "I merged nothing THIS TICK". It does not mean the daemon is running the code
# on disk, and the difference is the whole failure this script was written to end. A tick that merges
# and then DEFERS (box recording) leaves new code on disk and the old process serving it; every later
# tick then finds `before = after`, concludes "nothing to do", and never comes back. The deferral
# branch's own comment promised the opposite — "the next tick will take it once the night ends" — and
# the next tick could not, because it no longer had any way to know a restart was outstanding.
#
# Measured on vigil 2026-08-30: merged-and-deferred at 00:27 and again at 01:31, then TEN consecutive
# ticks reporting "up to date — nothing to do" while the daemon ran the pre-merge build. It was only
# rescued at 12:30 by the cron WATCHDOG restarting for an unrelated health reason — luck, not design.
# That is the same shape as the 2026-08-03 event in this file's own header (four days of stale code,
# "the pull had happened, nothing restarted the unit"), re-entered through the deferral path.
#
# So the question is now the honest one: is the daemon on the checkout? `$DEPLOYED_MARK` records what
# the UPDATER last deployed — written on a successful restart, and written on a DEFERRAL too (recording
# `$before`, the code the daemon keeps), so the outstanding restart survives into the next tick instead
# of evaporating with the variable that described it. It is NOT the sha the daemon is running — that is
# the process's own `/api/version` (below) — and the two part company after any restart the updater
# did not make, or after a docs-only advance (residue 2026-09-06-update-log-prints-marker-as-daemon).
# What the DAEMON is on, which is not `$before` once a deferral is outstanding. On a repeat deferral
# `before` equals `after` (nothing merged this tick), so deferring with `$before` would write the DISK
# sha and silently mark the debt paid — re-creating the bug one level down.
#
# THREE SOURCES, IN ORDER OF AUTHORITY, and the order is the fix for residue
# 2026-09-05-content-gate-diffs-from-a-stale-marker:
#   1. the process itself — `/api/version` reports the sha it STARTED on. Nothing can be more right
#      about what is running than the thing that is running.
#   2. `$DEPLOYED_MARK` — what the UPDATER last deployed. It is stale after any restart the updater did
#      not perform (measured 2026-09-05: marker 31064194 while the process served 487faf9c after three
#      hand restarts), and then the content gate diffs code the daemon ALREADY HAS, judges a restart
#      owed, and fires it — content-justified — at the first doff of the night. A fallback, and it says
#      so on every tick it is used, so a daemon that stops answering is never mistaken for one that did.
#   3. `$before` — when neither exists.
# The marker keeps its other job: it is what a DEFERRAL records so the debt survives the tick.
running_sha="$before"; running_label="the checkout is at"; fallback_note=""
api_sha="$(bash -c "$VERSION_FETCH" 2>/dev/null | python3 -c 'import sys,json
try: v = json.load(sys.stdin).get("git")
except Exception: v = None
print(v if isinstance(v, str) and v and v != "unknown" else "")' 2>/dev/null)"
if [ -n "$api_sha" ]; then
  running_sha="$api_sha"; running_label="the daemon is on"
elif [ -s "$DEPLOYED_MARK" ]; then
  running_sha="$(cat "$DEPLOYED_MARK" 2>/dev/null)"
  if [ -n "$running_sha" ]; then
    running_label="the deploy marker says"
    # Said only when a DECISION rests on it (below) — never as a heartbeat: `--pending-only` ticks
    # every two minutes and a healthy box must print nothing at all.
    fallback_note="daemon not answering at ${VERSION_URL} — using the deploy marker ${running_sha:0:12}, which records what the UPDATER last deployed and is stale after any restart it did not perform"
  else
    running_sha="$before"
  fi
fi

# ⚠️ AN ABBREVIATED SHA IS NOT A DIFFERENT COMMIT, AND THIS COMPARISON USED TO SAY IT WAS.
#
# `/api/version` reports what `build_id.probe` collected, and that is `git rev-parse --short HEAD` — an
# ABBREVIATION whose length is git's choice, not ours: measured 12 characters on 2026-09-19 and 8 on
# 2026-09-23 on the same box. `$after` is a full 40-character `rev-parse`. So `"$running_sha" != "$after"`
# was true for every commit that has ever existed, and `restart_owed` could never reach 0 through the
# second branch. Measured on vigil 2026-09-23, live, with the daemon running exactly the disk code:
#
#     restart still OWED from an earlier tick — the daemon is on beee0537, disk is at beee05377fc3
#
# with `git -C /opt/tepna rev-parse HEAD` = `beee05377fc39a9b2971838de6e5bf0363adbb31`. The daemon was on
# HEAD and the updater said it owed a restart, every two minutes, all night — 544 such lines on 09-22, of
# which 104 named a sha that is a PREFIX of the disk sha, i.e. the same commit twice.
#
# WHAT IT COSTS, stated accurately — because the first draft of this comment overstated it and the test
# that falsified the bug also falsified the claim. It does NOT cause a needless restart: the content gate
# below diffs `running_sha..after -- capture-host/`, git resolves the abbreviation there perfectly well,
# a same-commit range is empty, and that branch sets `restart_owed=0`. So the outcome was right.
#
# It cost two things. First, a FALSE line at a two-minute cadence — 544 of them on 09-22 — in the unit
# whose own header, forty lines above, forbids exactly this: "IT MUST NOT SPEAK WHEN THERE IS NOTHING TO
# SAY … a single line per tick is 720 lines a day in the journal of the unit whose legibility §4 is
# about". Second, and the reason to fix the comparison rather than the message: the right answer was
# being produced by a RESCUE rather than by the test being right. A second gate silently absorbing the
# first one's false positive is accidental correctness — narrow that gate's empty-delta branch even
# slightly (to a subset of `capture-host/`, say) and the false debt becomes a real restart.
#
# THE COMPARISON IS RESOLVED IN THE CHECKOUT, not string-matched. An abbreviation that names a commit the
# checkout has becomes that commit's full sha; one it does not have stays as it is and therefore still
# reads as owed, which is the honest answer — a daemon running code this checkout cannot name is exactly
# the case a restart is for. `--verify --quiet` with `^{commit}` also rejects an ambiguous prefix, and an
# ambiguous prefix is not evidence of agreement.
if [ -n "$running_sha" ] && [ "${#running_sha}" -lt 40 ]; then
  running_resolved="$(git -C "$REPO_DIR" rev-parse --verify --quiet "${running_sha}^{commit}" 2>/dev/null)" || running_resolved=""
  [ -n "$running_resolved" ] && running_sha="$running_resolved"
fi

restart_owed=0
if [ "$before" != "$after" ]; then
  restart_owed=1                         # merged this tick
elif [ "$running_sha" != "$after" ]; then
  restart_owed=1                         # an earlier tick merged and deferred; the gate below decides
fi

# --- 5b · the CONTENT gate: a sha that moved is not code that moved ------------------------------
# Measured on vigil 2026-09-05 13:40:45: the daemon was restarted to deploy `93a17e27`, a docs-only
# commit (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT-2026-09-05 C4). The night interlock above protected no
# night, because it was daytime — and a daytime restart still drops every live BLE link (the ring's
# charge-time sync, a Verity worn through the day) and re-runs bonding, at a repo cadence of 28
# merges/day, for a process whose code had not changed by one byte. The daemon runs `capture-host/`
# and nothing else: the bundles are served by Caddy out of `/srv/tepna/app` (step 3 keeps those
# current on every merge, restart or not), and the root docs/briefs/tools are not on its import path.
#
# So the question is asked of the CONTENT: a restart is owed iff the daemon's sha ≠ HEAD **and**
# `git diff --name-only <running>..HEAD -- capture-host/` is non-empty. That is the brief's §6.3 rule
# verbatim, and it is deliberately coarse — a tests-only or a comment-only change under capture-host/
# still restarts. Over-restarting is the safe direction; the gate exists to remove the gratuitous
# case, not to be clever about the marginal one.
#
# 🔴 FAIL TOWARD RESTART. A marker sha git cannot resolve (the 40-zero stale marker, a rewritten
# history, a hand-edited file) or a `git diff` that fails for any reason yields NO answer — and no
# answer must restore the old behaviour, not skip the restart. The guarantee being preserved is
# "the daemon never serves stale code"; this gate may only ever remove restarts it has PROVEN
# redundant. `--force-restart` bypasses the gate entirely: the operator asked for a restart, not for
# an opinion on whether one is needed.
#
# When the gate proves the delta docs-only the marker is ADVANCED to HEAD. The marker records what
# code the daemon is running, and for `capture-host/` that is now HEAD's code even though the process
# started on an older sha. `/api/version` keeps reporting the sha the process started on — that is
# correct (build_id.py: what is RUNNING, probed once at startup), and it will read older than the
# checkout after a docs-only deploy on purpose. Do not "fix" that by restarting.
#
# ⚠️ THE DEBT IS ANNOUNCED AFTER THE GATE, AND THE ADVANCE ONLY WHEN THE MARKER MOVES. Both lines used to
# print on every tick from a docs-only deploy to the daemon's next restart: the process keeps its start
# sha on purpose, so the sha test above stays true, and the gate then cancelled a debt that the journal
# had already called OWED. Measured on vigil 2026-11-17 to 2026-11-24: 2506 of 3112 OWED lines were
# cancelled in the same tick. A marker already at HEAD is an advance already reported.
delta_rc=0
if [ "$restart_owed" = 1 ] && [ "$MODE" != "--force-restart" ]; then
  # A sha git cannot resolve fails the diff itself (planted: the 40-zero marker), so the exit code is
  # the whole "unknowable" test — there is no separate resolvability check to fall out of sync with it.
  delta="$(git -C "$REPO_DIR" diff --name-only "$running_sha..$after" -- capture-host/ 2>/dev/null)"; delta_rc=$?
  if [ "$delta_rc" = 0 ] && [ -z "$delta" ]; then
    if [ "$(cat "$DEPLOYED_MARK" 2>/dev/null)" != "$after" ]; then
      # A verdict reached from the fallback authority says so, beside the verdict it informed.
      [ -n "$fallback_note" ] && say "$fallback_note"
      printf '%s\n' "$after" > "$DEPLOYED_MARK" 2>/dev/null || warn "could not record the deployed SHA at $DEPLOYED_MARK"
      say "no capture-host/ change between ${running_sha:0:12} and ${after:0:12} — the daemon's capture-host CODE is current (${running_label} ${running_sha:0:12}); marker advanced to ${after:0:12}, no restart"
    fi
    # An owed unit restart keeps the deferral streak open. The daemon's code is equal to HEAD here, so a
    # deferral below must record HEAD, or the next tick would report the same advance again.
    if [ "$unit_owed" = 1 ]; then running_sha="$after"; else _defer_clear; fi
    restart_owed=0
  fi
fi
if [ "$restart_owed" = 1 ]; then
  [ "$before" = "$after" ] && say "restart still OWED from an earlier tick — ${running_label} ${running_sha:0:12}, disk is at ${after:0:12}"
  [ -n "$fallback_note" ] && say "$fallback_note"
  [ "$delta_rc" != 0 ] && say "cannot establish what changed between ${running_sha:0:12} and ${after:0:12} — restarting rather than assuming nothing did"
fi
if [ "$unit_owed" = 1 ] && [ -e "$RELOAD_OWED_MARK" ]; then
  # Not this tick: systemd still holds the old unit. The full run above is red and tries the reload again.
  [ "$MODE" = --pending-only ] || say "the restart for ${DAEMON_UNIT_FILE##*/} waits — systemd has not reloaded its units"
elif [ "$unit_owed" = 1 ]; then
  say "restart OWED — ${DAEMON_UNIT_FILE##*/} changed on disk and the daemon still runs with the old unit settings"
  restart_owed=1
fi

if [ "$restart_owed" = 0 ]; then
  :                                      # the daemon is on the checkout — nothing to restart into
elif [ "$MODE" = "--no-restart" ]; then
  # A MACHINE-READABLE MARKER, because the caller must branch on this. Prose alone would make the API
  # parse an English sentence — the coupling that breaks the next time the wording improves.
  say "RESTART-OWED — new code is on disk and the daemon is still running the old build"
else
  state="$(recording_state)"
  # THE SECOND INTERLOCK, and it can only ever REFUSE. It never turns a recording box idle; it only
  # takes an idle verdict away, so adding it cannot widen when a restart happens.
  #
  # ⚠️ `unknown:` DEFERS, like an unreadable status.json does. An unreadable sysfs is the absence of
  # evidence about the links, not evidence that there are none (§∅) — and the cost of being wrong is
  # asymmetric: deferring loses a timer tick, restarting over a live link splits a wearer's night.
  if [ "$state" = idle ]; then
    ble="$(ble_quiet_state)"
    case "$ble" in
      quiet) ;;
      quiet:*) say "BLE ${ble#quiet:} — a charger is not a wearer's night, so it does not hold the restart" ;;
      *) state="ble:$ble" ;;
    esac
  fi
  forced=0
  if [ "$MODE" = "--force-restart" ] && [ "$state" != idle ]; then
    # Say what is being overridden rather than silently calling the box idle. A forced restart during a
    # recording is a legitimate operator decision; hiding which interlock it stepped over would make
    # the log unreadable afterwards — and this log is the only witness on a box nobody logs into.
    #
    # `forced` is carried SEPARATELY from `state` even though setting state=idle alone would reach the
    # right branch. It would also make the next line print "box is idle" about a box that is recording —
    # a log that contradicts the line above it, in the one record of why a night was cut short.
    say "forcing a restart despite: $state"
    forced=1
    state=idle
  fi
  case "$state" in
    idle)
      [ -x "$RESTART_SH" ] || die "new code is on disk but $RESTART_SH is missing — cannot complete the deploy"
      if [ "$forced" = 1 ]; then
        say "restarting the daemon — FORCED, the box was not idle"
      else
        say "box is idle — restarting the daemon"
      fi
      # tepna-restart.sh already confirms the unit came back (it sleeps, then checks is-active) and
      # reports a failed restart as a failure, so this does not need to re-check and must not assume.
      "${SUDO[@]}" "$RESTART_SH" restart || die "restart FAILED — the box is now running NEW code on disk with the OLD process, which is the exact state this script exists to prevent"
      printf '%s\n' "$after" > "$DEPLOYED_MARK" 2>/dev/null || warn "could not record the deployed SHA at $DEPLOYED_MARK"
      if [ -e "$UNIT_OWED_MARK" ] && [ ! -e "$RELOAD_OWED_MARK" ]; then rm -f "$UNIT_OWED_MARK" 2>/dev/null || warn "could not clear the owed unit restart at $UNIT_OWED_MARK"; fi
      say "daemon restarted on ${after:0:12}"
      _defer_clear
      ;;
    ble:*)
      # NAMED, never a bare "not idle": the log is the only witness on a box nobody logs into, and
      # "deferred" without the reason is indistinguishable from the daemon-state deferral above.
      say "deferring the restart — ${state#ble:} (a held BLE link is not an idle box; restarting would "\
        "split the wearer's night across the seam)"
      _defer_note "$state"
      ;;
    recording)
      # NOT an error, and must never be reported as one: deferring is this script working. The code is
      # on disk and the next tick will take it once the night ends.
      # Record what the daemon is STILL on, so the next tick can see the debt. Without this write the
      # deferral is indistinguishable from having nothing to do, which is precisely how it was lost.
      printf '%s\n' "$running_sha" > "$DEPLOYED_MARK" 2>/dev/null || warn "could not record the deployed SHA at $DEPLOYED_MARK"
      say "deferred — a device is recording; the daemon keeps the old code until the box is idle"
      _defer_note
      ;;
    harvesting)
      # Its OWN branch, not the catch-all: a harvest in flight is a known, legitimate reason to wait,
      # and the catch-all sets `drifted=1`, which fails the unit and reports root-level drift. Deferring
      # for 16-23 s of card read is this script working exactly as designed, and must not look like a
      # fault on a box nobody logs into. Same debt write as `recording` so the next tick still sees it.
      printf '%s\n' "$running_sha" > "$DEPLOYED_MARK" 2>/dev/null || warn "could not record the deployed SHA at $DEPLOYED_MARK"
      say "deferred — a CPAP harvest is running; the daemon keeps the old code until it finishes"
      _defer_note
      ;;
    pulling)
      # Its OWN branch for the same reason `harvesting` has one: a stored-session pull in flight is a
      # legitimate reason to wait, and the catch-all would set `drifted=1` and report it as root-level
      # drift on a box nobody logs into. A ring pull is seconds to a couple of minutes, so deferring
      # costs at most one tick — against discarding a transfer that has to be re-served from byte zero.
      printf '%s\n' "$running_sha" > "$DEPLOYED_MARK" 2>/dev/null || warn "could not record the deployed SHA at $DEPLOYED_MARK"
      say "deferred — a ring .dat pull owns the link; the daemon keeps the old code until it finishes"
      _defer_note
      ;;
    *)
      printf '%s\n' "$running_sha" > "$DEPLOYED_MARK" 2>/dev/null || true
      warn "deferred — cannot establish whether the box is recording (${state#unknown:}); refusing to restart blind"
      _defer_note
      drifted=1
      ;;
  esac
fi

# --- 6 · git's own clean-up, in the foreground and only into an idle box -------------------------
# Last, so it delays no deploy, and never on a tick that owes or took a restart: the daemon has just come
# up, or a night holds the box. Both interlocks of step 5 must be open, and any doubt means not now.
# `gc --auto` decides whether there is work, and returns at once when there is none.
# `--no-prune`: it packs, and it deletes no object that nothing refers to. That can be the only copy of work
# somebody did on the box, and a deletion on the box is the owner's.
# A clean-up that fails is a WARNING and never a failed run: the deploy above is complete.
# A clean-up can also end WELL and change nothing: `--no-prune` leaves the loose objects that nothing refers
# to, and git counts them again at each run. So after a good exit this asks git's own question once more, the
# way git asks it: is the number of objects in the one folder it samples above `gc.auto` / 256?
store_still_over_limit() {
  local limit sampled
  limit="$(git -C "$REPO_DIR" config --type=int --get gc.auto 2>/dev/null)" || limit=6700
  [ "$limit" -gt 0 ] || return 1
  sampled="$(find "$REPO_DIR/.git/objects/17" -maxdepth 1 -type f 2>/dev/null | wc -l)"
  [ "$sampled" -gt $(((limit + 255) / 256)) ]
}
_gc_wait_from() {
  printf '%s\n' "$1" > "$GC_MARK" 2>/dev/null || warn "could not record the failed clean-up at $GC_MARK"
}
store_clean_up() {
  local seen now before_n after_n rc=0
  now="$(date +%s)"
  seen="$(cat "$GC_MARK" 2>/dev/null)"
  case "$seen" in '' | *[!0-9]*) seen=0 ;; esac
  # A stamp from the future (a clock that stepped back) is no reason to wait.
  if [ "$seen" -le "$now" ] && [ $((now - seen)) -lt "$GC_WAIT_S" ]; then return 0; fi
  [ "$(recording_state)" = idle ] || return 0
  case "$(ble_quiet_state)" in quiet | quiet:*) ;; *) return 0 ;; esac
  before_n="$(git -C "$REPO_DIR" count-objects 2>/dev/null)"
  timeout -k 10 "$GC_LIMIT_S" nice -n 19 git -C "$REPO_DIR" -c gc.autoDetach=false gc --auto --no-prune -q </dev/null || rc=$?
  if [ "$rc" != 0 ]; then
    _gc_wait_from "$now"
    warn "git did not finish its clean-up of $REPO_DIR (exit ${rc}, 124 = stopped after ${GC_LIMIT_S}s) — the next try is in $((GC_WAIT_S / 3600))h"
    return 0
  fi
  after_n="$(git -C "$REPO_DIR" count-objects 2>/dev/null)"
  [ "$before_n" = "$after_n" ] || say "git cleaned its store — loose before: ${before_n}; after: ${after_n}"
  if store_still_over_limit; then
    _gc_wait_from "$now"
    warn "git cleaned its store and ${after_n} stay loose, because nothing refers to them — only a \`git prune\` removes them, and that is the owner's decision. The next clean-up is in $((GC_WAIT_S / 3600))h"
    return 0
  fi
  rm -f "$GC_MARK" 2>/dev/null
}
if [ "$MODE" = auto ] && [ "$FULL_RUN" = 1 ] && [ "$restart_owed" = 0 ]; then store_clean_up; fi

# A nonzero exit puts the unit in `failed`, which is the whole point: it is the one thing that makes
# root-level drift VISIBLE on a box nobody logs into. Silent success is the failure class this replaces.
exit "$drifted"
