#!/usr/bin/env bash
# tepna-capture — deploy/check-system-files.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# IS WHAT /etc IS RUNNING THE SAME AS WHAT THE REPO SAYS?
#
#   bash check-system-files.sh            report drift, exit 1 if any MANAGED file differs
#   sudo bash check-system-files.sh --install    copy the MANAGED files into place (never the rest)
#   bash check-system-files.sh --json     the same check, as one line of counts
#
# EXIT CODES
#   0   every file agrees with the repo: content, mode and owner
#   1   drift was FOUND. `--install` also gives 1 for a file that it repaired: run the check again for the verdict
#   3   `--install` put files in place and a reload FAILED, so the box still runs the old ones. The report
#       prints the command to run. A mark stays on disk, so each later check gives 1 with RELOAD OWED
#       until an `--install` reloads.
#   64  an argument that is not one of the two above. Nothing was read and nothing was written.
#
# ── WHY ────────────────────────────────────────────────────────────────────────────────────────────
# Three files are copied by hand into system directories and then nothing ever compares them again.
# They rot exactly like /srv/tepna/app did (fixed 2026-07-26 by sync-apps.sh, same day, one directory
# over): on that date the installed udev rule was TWO fixes behind the repo, and the box had spent the
# evening with a hot-plugged adapter unprotected because of it. Nothing said so — `systemctl status`
# was green, the file was present, and its content was a day old.
#
# ── WHERE A HELPER MAY WRITE (VIGIL-AUTO-UPDATE-FOLLOWUPS §3, audited 2026-08-15) ──────────────────
# A privileged helper spawned BY THE DAEMON inherits the unit's mount namespace, and `sudo` does NOT
# escape it — privilege is not a namespace. So a helper that writes outside the writable set fails with
# `Read-only file system`, which reads like a permissions bug and is a sandbox one. The writable set is
# TWO things, and only the first is a list anyone maintains:
#
#   1. ReadWritePaths  — /srv/tepna · /opt/tepna/capture-host · -/etc/chrony ·
#                        -/etc/systemd/timesyncd.conf.d · -/run/chrony
#   2. ProtectSystem=strict's own carve-out — /dev, /proc and /sys stay writable, maintained by nobody
#
# Audited, by reading what each installed helper actually writes rather than assuming:
#
#   tepna-rssi.sh      writes NOTHING (hcitool read → stdout)      cannot fail this way
#   tepna-clock.sh     /etc/chrony/… , /etc/systemd/timesyncd…     works BY BEING LISTED  ← the fragile one
#   tepna-btreset.sh   /sys/bus/usb/drivers/usb, /sys/bus/usb/…    works by the /sys carve-out
#   tepna-usbreset.sh  /sys/bus/usb/devices                        works by the /sys carve-out
#   tepna-cpap-wifi.sh /tmp/tepna-cpap-wifi                         works by PrivateTmp=yes in the unit
#   tepna-btmon.sh     /var/tmp                                    an operator runs it, outside the unit
#   tepna-restart.sh   /opt/tepna/.git (outside the list!)         FAILED — fixed by systemd-run --uid=vigil,
#                                                                  which starts the unit from PID 1, outside
#                                                                  the namespace
#
# So exactly ONE helper depends on the list. That is narrower than the brief assumed — but it is also
# the one nobody would notice breaking, because chrony keeps working from its existing config.
#
# ⚠ THE CLASS HAS ALREADY BITTEN A SECOND SUBSYSTEM. The journal carries 95 `Read-only file system`
# lines from the CPAP Wi-Fi path — /run/wpa_supplicant, /run/tepna-wpa, /tmp/tepna-wpa-1000, all outside
# the set — dated 2026-07-26 → 07-29 and none since, while `ReadWritePaths` was never changed. Harvest
# still runs daily, so it was fixed in code or that leg is no longer reached; which of the two is not
# established here. If you add a helper, check its writes against the two lists above BEFORE the box does.
#
# ── WHY IT ONLY INSTALLS WHAT THE REPO OWNS ────────────────────────────────────────────────────────
# This started life with two classes, MANAGED and TEMPLATED, on the belief that `tepna-capture.service`
# could not be installed from the repo because the repo's copy said `User=tepna` and no such user
# exists on this box. That belief was WRONG, and the way it was wrong is the lesson:
#
#     capture-host/systemd/tepna-capture.service   User=tepna    <- what this script was comparing
#                                                                   (DELETED 2026-08-05 — see below)
#     capture-host/deploy/tepna-capture.service    User=vigil    <- what is actually installed
#     ~vigil/tepna-capture.service                 (a day stale) <- what install-services.sh installed
#
# THREE files, one unit. The repo already carried a correct, committed site copy under deploy/, so
# nothing needed templating — and the TEMPLATED comparison, which normalises User/Group/ReadWritePaths
# away, papered over the difference between two SOURCES and reported "same but for site keys" about a
# file nobody installs. A checker watching the wrong source is worse than no checker.
#
# So TEMPLATED is GONE. Every file here is MANAGED: byte-compared against the copy that is actually
# installed, and installable with --install. If a future site genuinely needs different content, it
# edits the deploy/ copy — which is still just a managed file, in version control, byte-checked.
#
# What replaces it is `ambiguous()`: a managed file with a second, DIFFERENT copy anywhere in the repo
# is reported LOUD and exits non-zero, whether or not /etc currently matches. Two files with one name
# is the condition that produced this bug, and it must never be silent again.
#
# ── AND THEN IT FIRED, ON THE REAL BOX, FOREVER (2026-08-05) ───────────────────────────────────────
# `ambiguous()` was right and the repo was wrong: `systemd/tepna-capture.service` (User=tepna, installed
# by nobody) and `deploy/tepna-capture.service` (User=vigil, installed by install-services.sh) were both
# still present, so every run on vigil printed nine ✓ rows and then exited 1 on a permanent condition —
# `9 managed, 1 drifted, 1 AMBIGUOUS` with nothing actually stale. The duplicate is now DELETED and its
# unique documentation merged into the deploy/ copy.
#
# The lesson is about the REMEDY, not the detector: a gate whose red cannot be cleared by any action
# stops being read, which is the same "machinery that exists without exercising anything" failure this
# script was written to end. If `ambiguous()` fires, DELETE A FILE — do not add an exemption.
set -uo pipefail

SRC="${TEPNA_SRC:-$(cd "$(dirname "$0")/.." && pwd)}"          # …/capture-host
ETC_SYSTEMD="${TEPNA_ETC_SYSTEMD:-/etc/systemd/system}"
ETC_UDEV="${TEPNA_ETC_UDEV:-/etc/udev/rules.d}"
ETC_NETWORKD="${TEPNA_ETC_NETWORKD:-/etc/systemd/network}"
# needrestart's drop-in directory. The one file there keeps an unattended upgrade from restarting the
# capture daemon through a held night; `deploy/needrestart-tepna-capture.conf` carries the measurement.
# Nothing is reloaded for it — needrestart re-reads conf.d on every run.
ETC_NEEDRESTART="${TEPNA_ETC_NEEDRESTART:-/etc/needrestart/conf.d}"
# helper_path.SYSTEM_DIRS[0] — the ROOT-OWNED copies that hold the NOPASSWD sudoers grants, and the
# ones `helper_path.resolve()` returns in preference to the in-repo copy.
LIB_TEPNA="${TEPNA_LIB_DIR:-/usr/local/lib/tepna}"
# The live paths. A reload touches host state, so it runs only when the destination IS the live path. Tests
# move both sides together and put stub reload tools first on PATH.
HOST_SYSTEMD="${TEPNA_HOST_SYSTEMD:-/etc/systemd/system}"
HOST_UDEV="${TEPNA_HOST_UDEV:-/etc/udev/rules.d}"
HOST_NETWORKD="${TEPNA_HOST_NETWORKD:-/etc/systemd/network}"
# One argument or none. A misspelled `--install` used to run as the plain check, and `--json --install`
# installed nothing and said nothing.
INSTALL=0 JSON=0
if [ $# -gt 0 ]; then
  case "$#:$1" in
    1:--install) INSTALL=1 ;;
    1:--json) JSON=1 ;;
    *) echo "usage: $0 [--install | --json]" >&2; exit 64 ;;
  esac
fi
# Root owns every file below on a real box, and a helper with a sudo grant that somebody else owns is a
# way to root. A redirected run writes as an ordinary user, so there the owner is not checked.
OWNER=0:0
[ -z "${TEPNA_ETC_SYSTEMD:-}${TEPNA_ETC_UDEV:-}${TEPNA_ETC_NETWORKD:-}${TEPNA_ETC_NEEDRESTART:-}${TEPNA_LIB_DIR:-}" ] || OWNER=""
# `--json` emits ONE machine-readable line and suppresses the human report, so a scheduler can record
# COUNTS rather than a boolean. The exit code alone is not enough for that — not because it misses
# SUPERSEDED (it does not; a reportable SUPERSEDED increments `drift` on line ~168 and exits 1, measured)
# but because "something drifted" and "which class drifted" need different responses: a MANAGED drift is
# `--install`, a SUPERSEDED leftover is a hand `rm` this script deliberately never performs.
# Route the human report to /dev/null and keep fd 3 for the one JSON line, rather than threading an
# `if` through every echo in the file — fewer places to forget, and the report stays byte-identical
# for the interactive caller.
[ "$JSON" = "1" ] && exec 3>&1 1>/dev/null

# file | destination | class | mode (optional, default 0644)
#
# ⚠️ THE MODE COLUMN IS LOAD-BEARING, added 2026-08-04. The four root helpers below are EXECUTABLE
# scripts reached through scoped NOPASSWD sudoers grants (`sudo -n /usr/local/lib/tepna/<x>.sh …`).
# Both install sites used to force `install -m 0644`, so the moment any helper drifted, `--install`
# would "repair" it into a NON-EXECUTABLE file and break every one of those grants — including
# tepna-restart.sh, the one thing that lets a deploy finish itself without an interactive password.
# That is strictly worse than the drift it repairs, and it became reachable the moment these files
# were made MANAGED. A file that is installed must be installed with the mode it needs to work.
# ⚠️ tepna-report.service/.timer are DELIBERATELY ABSENT from this manifest. They are USER-scope units
# (~/.config/systemd/user), so they never appear under /etc/systemd — a MANAGED row for them would
# report them absent every run, forever, and a check that is always red is a check nobody reads.
#
# OPTIONAL is a file that only some boxes have: a unit that an operator installs by hand. When it is absent
# the report says so, no count moves and `--install` does not add it. When it is present it is compared and
# repaired like a MANAGED file.
#
# (The manifest below has NO comment syntax — every line in it is parsed as a row.)
MANIFEST="
systemd/99-tepna-btdongle.rules|$ETC_UDEV/99-tepna-btdongle.rules|MANAGED|0644
systemd/99-tepna-hidraw.rules|$ETC_UDEV/99-tepna-hidraw.rules|MANAGED|0644
systemd/99-tepna-btattach-hotplug.rules|$ETC_UDEV/99-tepna-btattach-hotplug.rules|MANAGED|0644
systemd/tepna-btattach-bind-to-tty.conf|$ETC_SYSTEMD/tepna-btattach@.service.d/bind-to-tty.conf|MANAGED|0644
systemd/tepna-usb-autosuspend.service|$ETC_SYSTEMD/tepna-usb-autosuspend.service|MANAGED|0644
deploy/tepna-capture.service|$ETC_SYSTEMD/tepna-capture.service|MANAGED|0644
deploy/needrestart-tepna-capture.conf|$ETC_NEEDRESTART/50-tepna-capture.conf|MANAGED|0644
systemd/tepna-update.service|$ETC_SYSTEMD/tepna-update.service|MANAGED|0644
systemd/tepna-update.timer|$ETC_SYSTEMD/tepna-update.timer|MANAGED|0644
systemd/tepna-update-pending.service|$ETC_SYSTEMD/tepna-update-pending.service|MANAGED|0644
systemd/tepna-update-pending.timer|$ETC_SYSTEMD/tepna-update-pending.timer|MANAGED|0644
systemd/tepna-radioclock.service|$ETC_SYSTEMD/tepna-radioclock.service|MANAGED|0644
systemd/tepna-avahi-name.service|$ETC_SYSTEMD/tepna-avahi-name.service|MANAGED|0644
systemd/tepna-sniff.service|$ETC_SYSTEMD/tepna-sniff.service|MANAGED|0644
systemd/tepna-sniff.timer|$ETC_SYSTEMD/tepna-sniff.timer|MANAGED|0644
systemd/tepna-fold.service|$ETC_SYSTEMD/tepna-fold.service|MANAGED|0644
systemd/tepna-fold.timer|$ETC_SYSTEMD/tepna-fold.timer|MANAGED|0644
systemd/tepna-stitch31.service|$ETC_SYSTEMD/tepna-stitch31.service|MANAGED|0644
systemd/tepna-stitch31.timer|$ETC_SYSTEMD/tepna-stitch31.timer|MANAGED|0644
systemd/tepna-nights.service|$ETC_SYSTEMD/tepna-nights.service|MANAGED|0644
systemd/tepna-nights.timer|$ETC_SYSTEMD/tepna-nights.timer|MANAGED|0644
systemd/tepna-btattach@.service|$ETC_SYSTEMD/tepna-btattach@.service|OPTIONAL|0644
systemd/tepna-seal-audit.service|$ETC_SYSTEMD/tepna-seal-audit.service|OPTIONAL|0644
systemd/tepna-seal-audit.timer|$ETC_SYSTEMD/tepna-seal-audit.timer|OPTIONAL|0644
tepna-clock.sh|$LIB_TEPNA/tepna-clock.sh|MANAGED|0755
tepna-restart.sh|$LIB_TEPNA/tepna-restart.sh|MANAGED|0755
tepna-sysfiles.sh|$LIB_TEPNA/tepna-sysfiles.sh|MANAGED|0755
tepna-rssi.sh|$LIB_TEPNA/tepna-rssi.sh|MANAGED|0755
tepna-usbreset.sh|$LIB_TEPNA/tepna-usbreset.sh|MANAGED|0755
tepna-btreset.sh|$LIB_TEPNA/tepna-btreset.sh|MANAGED|0755
tepna-btmon.sh|$LIB_TEPNA/tepna-btmon.sh|MANAGED|0755
tepna-cpap-wifi.sh|$LIB_TEPNA/tepna-cpap-wifi.sh|MANAGED|0755
tepna-wifi.sh|$LIB_TEPNA/tepna-wifi.sh|MANAGED|0755
"

# A managed file with a second, DIFFERENT copy somewhere else in the repo means "which one is the
# source?" has more than one answer — exactly the condition that made this script's first green a lie
# (see the header). Reported per file, always, whether or not /etc currently matches.
ambiguous() {
  local rel="$1" name twin found=""
  name="$(basename "$rel")"
  while IFS= read -r twin; do
    [ "$twin" = "$SRC/$rel" ] && continue
    cmp -s "$SRC/$rel" "$twin" || found="$found $twin"
  done < <(find "$SRC" -type f -name "$name" 2>/dev/null)
  if [ -n "$found" ]; then
    printf '      \u26a0 AMBIGUOUS SOURCE — a different copy of %s also exists:%s\n' "$name" "$found"
    return 1
  fi
  return 0
}

# /etc files that a MANAGED file above has replaced. Reported, NEVER deleted.
#
# Adopting a hand-installed file under a new name leaves the old one behind, still active — for udev
# that means the same rule loaded twice, which is harmless right up until the two copies disagree and
# the winner is decided by filename sort order. That is `ambiguous()`'s problem pointed at /etc instead
# of the repo, and it arrived the moment `99-tepna-hidraw.rules` absorbed `99-polar-hidraw.rules`
# (2026-08-08): identical content on day one, and nothing that would ever say otherwise.
#
# Reported rather than removed, deliberately. `--install` is safe to re-run because everything it writes
# is recoverable from the repo; an `rm` is not, and this script does not know whether an operator put
# that file there for a reason this repo has not been told about. Print the exact command and let a
# human own it — the same line the header draws around being a checker.
SUPERSEDED="
$ETC_UDEV/99-polar-hidraw.rules|systemd/99-tepna-hidraw.rules
"

drift=0 managed=0 missing=0 installed=0 ambig=0 stale_etc=0 absent_src=0 not_inst=0
wrong_mode=0 wrong_owner=0 not_read=0 new_udev=0 new_networkd=0 new_systemd=0 reload_failed=0 reload_owed=0

# ── AN OWED RELOAD IS A STATE ──────────────────────────────────────────────────────────────────────
# After a reload that failed, the next check found equal files, so the reload was never tried again. The
# mark is made BEFORE the file is written and removed only by a reload that worked, so an install that
# dies between the two is covered too.
_reload_mark() { printf '%s/.reload-owed-%s' "$LIB_TEPNA" "$1"; }
_reload_live() { # is this kind's destination the live path?
  case "$1" in
    udev)     [ "$ETC_UDEV" = "$HOST_UDEV" ] ;;
    networkd) [ "$ETC_NETWORKD" = "$HOST_NETWORKD" ] ;;
    systemd)  [ "$ETC_SYSTEMD" = "$HOST_SYSTEMD" ] ;;
    *)        return 1 ;;
  esac
}

# Put one file in place and note which subsystem must read it again.
put() { # source · destination · mode
  local kind="" mark
  case "$2" in
    "$ETC_UDEV"/*) kind=udev ;;
    "$ETC_SYSTEMD"/*) kind=systemd ;;
    "$ETC_NETWORKD"/*) kind=networkd ;;
  esac
  if _reload_live "$kind"; then
    mark="$(_reload_mark "$kind")"
    if ! { mkdir -p "$LIB_TEPNA" && : > "$mark"; } 2>/dev/null; then
      echo "      ✗ cannot record the owed $kind reload at $mark — not installed (need root?)"
      return
    fi
  fi
  if ! install -D -m "$3" "$1" "$2"; then
    echo "      ✗ install failed (need root?)"
    return
  fi
  echo "      installed"
  installed=$((installed + 1))
  case "$kind" in
    udev) new_udev=1 ;;
    systemd) new_systemd=1 ;;
    networkd) new_networkd=1 ;;
  esac
}

# What is wrong with an installed file, into `wrong` ("" = nothing). A value that cannot be read is its
# own state: it is not a difference, and it is never "in sync".
compare_installed() { # source · destination · mode
  local st rc=0
  wrong=""
  cmp -s "$1" "$2" || rc=$?
  case "$rc" in
    0) ;;
    1) wrong="; STALE — /etc differs from the repo" ;;
    *) wrong="; CONTENT NOT READ"; not_read=$((not_read + 1)) ;;
  esac
  if ! st="$(stat -L -c '%a %u:%g' "$2" 2>/dev/null)" || [ -z "$st" ]; then
    wrong="$wrong; MODE AND OWNER NOT READ"
    # One file, one count, also when neither its bytes nor its mode could be read.
    [ "$rc" -gt 1 ] || not_read=$((not_read + 1))
  else
    if [ "${st% *}" != "${3#0}" ]; then
      wrong="$wrong; WRONG MODE — ${st% *}, not ${3#0}"
      wrong_mode=$((wrong_mode + 1))
    fi
    if [ -n "$OWNER" ] && [ "${st#* }" != "$OWNER" ]; then
      wrong="$wrong; WRONG OWNER — ${st#* }, not $OWNER"
      wrong_owner=$((wrong_owner + 1))
    fi
  fi
  wrong="${wrong#; }"
}

printf '  %-38s %-10s %s\n' "file" "class" "state"
while IFS='|' read -r rel dest cls mode; do
  [ -n "$rel" ] || continue
  mode="${mode:-0644}"
  src="$SRC/$rel"
  name="$(basename "$rel")"
  if [ ! -f "$src" ]; then
    printf '  %-38s %-10s %s\n' "$name" "$cls" "✗ MISSING FROM REPO"
    # Counted apart from the box-absent state below. `--install` reads this file, so an absent source
    # is the one drift class this script can report and never remedy. See the JSON comment at the end.
    missing=$((missing + 1)); absent_src=$((absent_src + 1)); drift=$((drift + 1)); continue
  fi
  if [ ! -f "$dest" ]; then
    if [ "$cls" = "OPTIONAL" ]; then
      printf '  %-38s %-10s %s\n' "$name" "$cls" "– not installed (optional)"
      continue
    fi
    printf '  %-38s %-10s %s\n' "$name" "$cls" "✗ NOT INSTALLED  → $dest"
    missing=$((missing + 1)); not_inst=$((not_inst + 1)); drift=$((drift + 1))
    [ "$INSTALL" = "0" ] || put "$src" "$dest" "$mode"
    continue
  fi

  managed=$((managed + 1))
  # An ambiguous source counts as drift (below) and forces exit 1 — so it MUST NOT also print
  # "in sync". Until 2026-08-04 it did: the table said ✓ for a file the summary counted as drifted,
  # which on the real box read as "3 managed, 1 drifted" with EVERY ROW GREEN and nothing to point at.
  amb=""
  ambiguous "$rel" || { ambig=$((ambig + 1)); drift=$((drift + 1)); amb="  ⚠ ambiguous source"; }
  compare_installed "$src" "$dest" "$mode"
  if [ -z "$wrong" ]; then
    printf '  %-38s %-10s %s\n' "$name" "$cls" "✓ content in sync$amb"
  else
    printf '  %-38s %-10s %s\n' "$name" "$cls" "✗ $wrong"
    drift=$((drift + 1))
    [ "$INSTALL" = "0" ] || put "$src" "$dest" "$mode"
  fi
done <<< "$MANIFEST"

# Superseded /etc files — only worth reporting once their replacement is actually in place, or the
# advice would be "delete the working file and install nothing", which is how a box loses a rule.
while IFS='|' read -r old_dest by_rel; do
  [ -n "$old_dest" ] || continue
  [ -e "$old_dest" ] || continue
  if [ -f "$SRC/$by_rel" ] && [ -f "$ETC_UDEV/$(basename "$by_rel")" ]; then
    printf '  %-38s %-10s %s\n' "$(basename "$old_dest")" "SUPERSEDED" "✗ still in /etc — replaced by $(basename "$by_rel")"
    printf '      remove it by hand (this script never deletes):  sudo rm %s\n' "$old_dest"
    stale_etc=$((stale_etc + 1)); drift=$((drift + 1))
  fi
done <<< "$SUPERSEDED"

# Make one subsystem read its files again. A command that fails is reported with its own words and with
# the command to run. The mark stays, so a later check still says that the reload is owed.
reload() { # kind · words · command…
  local kind="$1" what="$2" said
  shift 2
  if said="$("$@" 2>&1)" && rm -f "$(_reload_mark "$kind")"; then
    echo "  $what reloaded"
    return
  fi
  reload_failed=1 reload_owed=$((reload_owed + 1)) drift=$((drift + 1))
  echo "  ✗ $what NOT RELOADED — the new files are in place and the box still uses the old ones"
  [ -z "$said" ] || printf '      %s\n' "$said"
  echo "      to try it again, run this script with --install. The command is:  sudo $*"
}

echo
if [ "$INSTALL" = "1" ] && [ "$installed" -gt 0 ]; then
  # Reload only the subsystem whose files were replaced. All are safe while capture runs: udev rules apply to
  # FUTURE events, and daemon-reload re-reads unit files without restarting anything.
  #
  # ...AND ONLY WHEN WE INSTALLED INTO THE REAL HOST PATHS (CAPTURE-HOST-DEEP-AUDIT §E6). These ran
  # unconditionally on any install, while TEPNA_ETC_SYSTEMD/TEPNA_ETC_UDEV exist precisely so a caller
  # can install SOMEWHERE ELSE — which is exactly what tests/test_deploy_sync_apps.py does. So the test
  # suite installed into a tmpdir and then reloaded the developer's OWN systemd; on a desktop that is a
  # blocking polkit password dialog, hidden from pytest output by the `2>/dev/null` below. Measured: 14
  # prompts in 20 minutes, pytest blocked on each until cancelled.
  #
  #   polkitd: Operator of unix-session:3 FAILED to authenticate to gain authorization for action
  #   org.freedesktop.systemd1.reload-daemon ... [systemctl daemon-reload] (owned by unix-user:michal)
  #
  # A redirected install has no business touching host state. Each reload is gated on ITS OWN path so a
  # partial redirect cannot leak either.
  if [ "$new_udev" = "1" ] && ! _reload_live udev; then
    echo "  udev NOT reloaded — installed to $ETC_UDEV, not the host path"
  fi
  if [ "$new_networkd" = "1" ] && ! _reload_live networkd; then
    echo "  networkd NOT reloaded — installed to $ETC_NETWORKD, not the host path"
  fi
  if [ "$new_systemd" = "1" ] && ! _reload_live systemd; then
    echo "  systemd NOT reloaded — installed to $ETC_SYSTEMD, not the host path"
  fi
  echo "  $installed file(s) installed — nothing restarted, so a running capture is untouched"
fi
# The loop also runs when nothing was installed: a reload that an EARLIER install still owes is tried again.
# networkd only re-reads .network files, and that does NOT disturb an established link. No row above goes to
# networkd today, so that branch waits for one.
for kind in udev networkd systemd; do
  _reload_live "$kind" && [ -e "$(_reload_mark "$kind")" ] || continue
  if [ "$INSTALL" = "0" ]; then
    echo "  ✗ $kind RELOAD OWED — an earlier install could not reload, so its files are not in effect"
    reload_owed=$((reload_owed + 1)) drift=$((drift + 1))
    continue
  fi
  case "$kind" in
    udev)     reload udev "udev rules" udevadm control --reload-rules ;;
    networkd) reload networkd "networkd config" networkctl reload ;;
    systemd)  reload systemd "systemd units" systemctl daemon-reload ;;
  esac
done
echo "  $managed managed, $drift drifted$([ "$ambig" -gt 0 ] && echo ", $ambig AMBIGUOUS")$([ "$stale_etc" -gt 0 ] && echo ", $stale_etc SUPERSEDED")$([ "$reload_owed" -gt 0 ] && echo ", $reload_owed RELOAD OWED")$([ "$absent_src" -gt 0 ] && echo ", $absent_src ABSENT FROM THE REPO — --install cannot fix those")"
if [ "$JSON" = "1" ]; then
  # ⚠️ `drifted` INCLUDES `superseded` — line ~168 increments both, which is why a SUPERSEDED leftover
  # exits 1. `managedDrifted` is published separately because the two need OPPOSITE responses: a managed
  # drift is fixed by `--install`, a superseded leftover by a hand `rm` this script never performs.
  # A consumer that adds `drifted + superseded` would double-count; one that reads only `drifted` cannot
  # tell which action is owed. Both are published so neither mistake is available.
  #
  # ⚠️ `missing` CARRIES THE SAME TRAP, and it hid for longer because the two states print the same
  # machine line. A source absent from the repo and a file absent from the box each increment `missing`
  # and `drifted`, and their remedies are opposite: `--install` writes the box-absent file from the
  # repo, and nothing this script runs restores a repo source somebody deleted or renamed. So the two
  # halves are published beside the total, and `sourceAbsent + notInstalled == missing` holds for the
  # same reason `managedDrifted + superseded == drifted` does above. A `managedDrifted` row that is
  # really an absent source is a red no `--install` clears, and the header's own rule applies: a red
  # that no action clears stops being read.
  #
  # `wrongMode`, `wrongOwner` and `notRead` say WHY a present file drifted. They are not parts of a sum:
  # one file can have a wrong mode and a wrong owner, and it is one file in `drifted`.
  printf '{"managed":%d,"drifted":%d,"managedDrifted":%d,"superseded":%d,"ambiguous":%d,"missing":%d,"sourceAbsent":%d,"notInstalled":%d,"wrongMode":%d,"wrongOwner":%d,"notRead":%d,"reloadOwed":%d}\n' \
    "$managed" "$drift" "$((drift - stale_etc))" "$stale_etc" "$ambig" "$missing" "$absent_src" "$not_inst" \
    "$wrong_mode" "$wrong_owner" "$not_read" "$reload_owed" >&3
fi
[ "$reload_failed" -eq 0 ] || exit 3
[ "$drift" -eq 0 ] || exit 1
exit 0
