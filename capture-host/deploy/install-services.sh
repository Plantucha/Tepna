#!/usr/bin/env bash
# tepna-capture — deploy/install-services.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
# Installs BOTH services as root:  sudo bash install-services.sh
#   tepna-capture — the BLE capture daemon (systemd-managed, survives reboot)
#   tepna-web     — Caddy serving the bundled Dex apps at ONE pinned origin
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo: sudo bash $0"; exit 1; }
OWNER=vigil
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
# A TICK READS THE RESULT OF ITS COMMAND, and each step that failed counts. The later steps still run, so
# one failure does not cost the rest of the install, and the exit code at the end carries the count: 0 = no
# step failed, 1 = at least one did. Until 2026-12 three timers printed a tick after a failed enable.
FAILS=0
bad() { echo "  ✗ $*"; FAILS=$((FAILS + 1)); }
when() { systemctl show "$1" -p NextElapseUSecRealtime --value 2>/dev/null || echo 'next firing unknown'; }

say "1/5  capture unit"
# SOURCE OF TRUTH: the repo's deploy/ copy, NOT $HOME. Until 2026-07-26 this line installed
# ~vigil/tepna-capture.service — a hand-edited file outside version control that nothing kept in
# step with the repo. By the time it was noticed it was a day stale and differed from what was running,
# so a deploy would have SILENTLY REVERTED that day's CAP_NET_ADMIN grant and re-disarmed the
# watchdog's recovery ladder — a fix undone by the tool meant to ship it, with every gate still green.
UNIT_SRC="$(cd "$(dirname "$0")" && pwd)/tepna-capture.service"
[ -f "$UNIT_SRC" ] || { echo "  ✗ unit source missing: $UNIT_SRC"; exit 1; }
install -m644 "$UNIT_SRC" /etc/systemd/system/tepna-capture.service || bad "could not install tepna-capture.service"
systemctl daemon-reload || bad "daemon-reload failed"
systemctl enable --now tepna-capture || bad "could not enable tepna-capture"
sleep 5
if systemctl is-active tepna-capture >/dev/null; then
  echo "  ✓ active"
else
  bad "NOT active:"; journalctl -u tepna-capture -n 15 --no-pager | sed 's/^/    /'
fi

say "1c/5  self-sustained fold (VIGIL-SELF-SUSTAINED-FOLDING)"
# From the repo for the same reason as every unit above — a hand-placed copy is a file nothing keeps in
# step. The fold runs UNPRIVILEGED as vigil inside a 4G cgroup fence, so the worst it can do to a
# recording is nothing.
FOLD_SRC="$(cd "$(dirname "$0")/.." && pwd)/systemd"
if [ -f "$FOLD_SRC/tepna-fold.service" ] && [ -f "$FOLD_SRC/tepna-fold.timer" ]; then
  # `enable --now` the TIMER, never the service: the service is oneshot, so starting it here would run
  # a whole corpus fold in the middle of an install.
  if install -m644 "$FOLD_SRC/tepna-fold.service" /etc/systemd/system/tepna-fold.service \
    && install -m644 "$FOLD_SRC/tepna-fold.timer" /etc/systemd/system/tepna-fold.timer \
    && systemctl daemon-reload \
    && systemctl enable --now tepna-fold.timer; then
    echo "  ✓ fold timer enabled ($(when tepna-fold.timer))"
  else
    bad "fold timer NOT enabled"
  fi
  # The box has no node runtime as shipped. The wrapper exits 4 and says so, which systemd reads as
  # success, so an un-owed Node install shows here rather than as a daily failure mail.
  command -v node >/dev/null 2>&1 || echo "  ⚠ no node on this box — every firing will exit 4 (nothing folded) until a runtime is installed"
else
  echo "  ⚠ fold unit absent from $FOLD_SRC — skipped"
fi

say "1e/5  daily 31-day stitched result"
# The same fence as the fold. Exit 3 (a manifest night changed in the last 30 min) is success.
if [ -f "$FOLD_SRC/tepna-stitch31.service" ] && [ -f "$FOLD_SRC/tepna-stitch31.timer" ]; then
  if install -m644 "$FOLD_SRC/tepna-stitch31.service" /etc/systemd/system/tepna-stitch31.service \
    && install -m644 "$FOLD_SRC/tepna-stitch31.timer" /etc/systemd/system/tepna-stitch31.timer \
    && systemctl daemon-reload \
    && systemctl enable --now tepna-stitch31.timer; then
    echo "  ✓ 31-day timer enabled ($(when tepna-stitch31.timer))"
  else
    bad "31-day timer NOT enabled"
  fi
else
  echo "  ⚠ 31-day unit absent from $FOLD_SRC — skipped"
fi

say "1f/5  nightly seal audit (CAPTURE-NIGHT-SEAL §6)"
# The same fence as the fold. ProtectSystem=strict leaves the unit one writable directory, which must
# exist before the unit starts: created here, owned by the vigil user. The unit exits 0 and says OFF while
# seal.enabled is false, so enabling the timer on a box that does not seal costs one log line a day.
if [ -f "$FOLD_SRC/tepna-seal-audit.service" ] && [ -f "$FOLD_SRC/tepna-seal-audit.timer" ]; then
  if install -d -o "${TEPNA_USER:-vigil}" -g "${TEPNA_USER:-vigil}" -m 0750 /srv/tepna/seal-audit \
    && install -m644 "$FOLD_SRC/tepna-seal-audit.service" /etc/systemd/system/tepna-seal-audit.service \
    && install -m644 "$FOLD_SRC/tepna-seal-audit.timer" /etc/systemd/system/tepna-seal-audit.timer \
    && systemctl daemon-reload \
    && systemctl enable --now tepna-seal-audit.timer; then
    echo "  ✓ seal-audit timer enabled ($(when tepna-seal-audit.timer))"
  else
    bad "seal-audit timer NOT enabled"
  fi
else
  echo "  ⚠ seal-audit unit absent from $FOLD_SRC — skipped"
fi

say "1g/5  the rows of the Nights list, computed before a person asks"
# The same fence as the fold, and one writable directory that must exist before the unit starts.
if [ -f "$FOLD_SRC/tepna-nights.service" ] && [ -f "$FOLD_SRC/tepna-nights.timer" ]; then
  if install -d -o "${TEPNA_USER:-vigil}" -g "${TEPNA_USER:-vigil}" -m 0755 /srv/tepna/run \
    && install -m644 "$FOLD_SRC/tepna-nights.service" /etc/systemd/system/tepna-nights.service \
    && install -m644 "$FOLD_SRC/tepna-nights.timer" /etc/systemd/system/tepna-nights.timer \
    && systemctl daemon-reload \
    && systemctl enable --now tepna-nights.timer; then
    echo "  ✓ nights timer enabled ($(when tepna-nights.timer))"
  else
    bad "nights timer NOT enabled"
  fi
else
  echo "  ⚠ nights unit absent from $FOLD_SRC — skipped"
fi

say "1b/5  unattended deploy completion (VIGIL-AUTO-UPDATE)"
# Installed from the repo for the same reason as the capture unit above — a hand-placed copy is a file
# nothing keeps in step. The updater it schedules runs UNPRIVILEGED as vigil and cannot write /etc; the
# one privileged thing it does goes through the existing tepna-restart.sh grant. See tepna-update.sh.
UPD_SRC="$(cd "$(dirname "$0")/.." && pwd)/systemd"
if [ -f "$UPD_SRC/tepna-update.service" ] && [ -f "$UPD_SRC/tepna-update.timer" ]; then
  # `enable --now` the TIMER, never the service: the service is oneshot, so starting it here would run a
  # deploy in the middle of an install.
  if install -m644 "$UPD_SRC/tepna-update.service" /etc/systemd/system/tepna-update.service \
    && install -m644 "$UPD_SRC/tepna-update.timer" /etc/systemd/system/tepna-update.timer \
    && systemctl daemon-reload \
    && systemctl enable --now tepna-update.timer >/dev/null 2>&1; then
    echo "  ✓ tepna-update.timer $(systemctl is-active tepna-update.timer)"
  else
    bad "tepna-update.timer failed to enable"
  fi
else
  bad "updater units missing under $UPD_SRC"
fi

# THE PATIENT RESTART (§4), INSTALLED BUT NOT ENABLED. Its timer takes an owed restart within ~2 min of
# the box going idle instead of within ~1 h — worth a median 8.27 h of running on-disk-but-not-loaded
# code. It is deliberately left OFF: it changes when the daemon is restarted, and a restart drops every
# live BLE link, so turning it on for a recording box is an owner decision and not an installer's.
# Until it is enabled the hourly unit behaves exactly as it does today.
if [ -f "$UPD_SRC/tepna-update-pending.service" ] && [ -f "$UPD_SRC/tepna-update-pending.timer" ]; then
  # NOT enabled, and reported rather than faked: an installer that printed a tick here would be claiming
  # a behaviour change nobody authorised.
  if install -m644 "$UPD_SRC/tepna-update-pending.service" /etc/systemd/system/tepna-update-pending.service \
    && install -m644 "$UPD_SRC/tepna-update-pending.timer" /etc/systemd/system/tepna-update-pending.timer \
    && systemctl daemon-reload; then
    echo "  ✓ tepna-update-pending units installed (NOT enabled — owner decision)"
    echo "    → enable when wanted: systemctl enable --now tepna-update-pending.timer"
  else
    bad "tepna-update-pending units NOT installed"
  fi
else
  bad "patient-restart units missing under $UPD_SRC"
fi

# THE RADIO CLOCK (RADIO-CLOCK-SIDECAR-2026-09-07), INSTALLED BUT NOT ENABLED. It records the Nordic
# controller's connection-event anchors beside the night as an optional second clock, on its own unit
# with CAP_NET_RAW only — tepna-capture is not touched and keeps running without those capabilities,
# which is the owner's first invariant. Left OFF for two independent reasons: `radio_clock.enabled` is
# false by default in the config, and the unit is not enabled here. On a non-Nordic box it would exit 0
# and write nothing anyway, but installing-and-enabling would still be asserting a capability nobody
# measured on THIS box.
if [ -f "$UPD_SRC/tepna-radioclock.service" ]; then
  if install -m644 "$UPD_SRC/tepna-radioclock.service" /etc/systemd/system/tepna-radioclock.service \
    && systemctl daemon-reload; then
    echo "  ✓ tepna-radioclock.service installed (NOT enabled — needs radio_clock.enabled and a Nordic radio)"
    echo "    → enable when wanted: systemctl enable --now tepna-radioclock.service"
  else
    bad "tepna-radioclock.service NOT installed"
  fi
else
  bad "radio-clock unit missing under $UPD_SRC"
fi

say "1c/5  nightly BLE air audit (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT D3)"
# Same shape as the updater: an unprivileged oneshot on a timer, installed from the repo. It needs the
# nRF Sniffer on the bus and the extcap under the vigil user's ~/.config/wireshark/extcap — neither
# is installed here; on a box without them the unit FAILS visibly (exit 5/6), which is the point.
if [ -f "$UPD_SRC/tepna-sniff.service" ] && [ -f "$UPD_SRC/tepna-sniff.timer" ]; then
  if install -m644 "$UPD_SRC/tepna-sniff.service" /etc/systemd/system/tepna-sniff.service \
    && install -m644 "$UPD_SRC/tepna-sniff.timer" /etc/systemd/system/tepna-sniff.timer \
    && systemctl daemon-reload \
    && systemctl enable --now tepna-sniff.timer >/dev/null 2>&1; then
    echo "  ✓ tepna-sniff.timer $(systemctl is-active tepna-sniff.timer)"
  else
    bad "tepna-sniff.timer failed to enable"
  fi
else
  bad "sniff units missing under $UPD_SRC"
fi

say "1d/5  morning report (one file per night, one line to the operator)"
# ⚠️ USER SCOPE, unlike the units above. It needs no privilege — it reads finished files and posts one
# webhook — and installing it system-wide would repeat the sniffer unit's confusion, where a user-scope
# install silently no-ops `After=`/`User=`/`Group=`. Installed for the SERVICE user so its `--user`
# manager owns it; a system install would also put the webhook token's reader under root for no gain.
if [ -f "$UPD_SRC/tepna-report.service" ] && [ -f "$UPD_SRC/tepna-report.timer" ]; then
  _ud="$(getent passwd "${TEPNA_USER:-vigil}" | cut -d: -f6)/.config/systemd/user"
  # `--user` needs that user's own manager, and enabling it from here needs their bus. Reported rather
  # than faked: an install step that cannot verify its own result must say so, not print a tick.
  if install -d -o "${TEPNA_USER:-vigil}" -g "${TEPNA_USER:-vigil}" "$_ud" \
    && install -m644 -o "${TEPNA_USER:-vigil}" -g "${TEPNA_USER:-vigil}" \
      "$UPD_SRC/tepna-report.service" "$_ud/tepna-report.service" \
    && install -m644 -o "${TEPNA_USER:-vigil}" -g "${TEPNA_USER:-vigil}" \
      "$UPD_SRC/tepna-report.timer" "$_ud/tepna-report.timer"; then
    echo "  ✓ tepna-report units installed to $_ud"
    echo "    → enable as ${TEPNA_USER:-vigil}: systemctl --user enable --now tepna-report.timer"
  else
    bad "tepna-report units NOT installed"
  fi
else
  bad "report units missing under $UPD_SRC"
fi

say "2/5  mDNS so the origin is a NAME, not an IP"
# PIN ONE ORIGIN. localStorage is per-origin, so http://vigil.local, http://localhost and
# http://192.168.0.61 are THREE different profiles + longitudinal histories. A DHCP lease change would
# silently orphan every stored night if the IP were the pin; a .local name survives it.
if apt-get install -y -qq avahi-daemon >/dev/null 2>&1; then echo "  ✓ avahi-daemon"; else bad "avahi install failed"; fi
systemctl enable --now avahi-daemon >/dev/null 2>&1 || true

# ⚠️ AND RECLAIM THE NAME WHEN AVAHI TAKES IT AWAY. A boot soon after the previous one can collide with
# the box's own stale record: on 2026-09-23 avahi renamed vigil to vigil-2 and kept it for four hours,
# so http://vigil.local/monitor did not resolve while the monitor served 200 on localhost. The check is
# its own unit, pulled in by the capture unit with Wants= and never ordered before it, so a slow avahi
# restart cannot delay a capture start. RESIDUE 2026-09-23-avahi-renames-the-box-after-a-quick-reboot.
if [ -f "$UPD_SRC/tepna-avahi-name.service" ]; then
  if install -m644 "$UPD_SRC/tepna-avahi-name.service" /etc/systemd/system/tepna-avahi-name.service \
    && systemctl daemon-reload \
    && systemctl enable --now tepna-avahi-name.service >/dev/null 2>&1; then
    echo "  ✓ tepna-avahi-name (mDNS name reclaimed at boot)"
  else
    bad "tepna-avahi-name enable failed"
  fi
else
  bad "tepna-avahi-name.service not found in $UPD_SRC"
fi

say "3/5  web server"
# ── THE WEB CONFIG HAS ONE SOURCE, AND IT IS NOT THIS FILE ────────────────────────────────────────
# This step used to write its own /etc/caddy/Caddyfile. It had drifted badly from the one
# expose-monitor.sh writes — no /monitor route, no /captures route, and a bare `encode gzip` with no
# match block. Re-running install-services.sh on a working box would therefore have DELETED the
# monitor and restored the exact gzip stall that froze the live waveform for a day (the encoder
# buffers until a deflate block fills; an SSE stream never ends, so /api/stream/ecg delivered 0
# frames in 30 s to any browser). Two files owning one config is how that happens, so this one no
# longer owns it: it installs Caddy and hands over.
if apt-get install -y -qq caddy >/dev/null 2>&1; then
  echo "  ✓ caddy from apt"
  install -d -o $OWNER -g $OWNER /var/log/tepna
  if [ -s /etc/caddy/Caddyfile ] && grep -q "handle_path /monitor" /etc/caddy/Caddyfile; then
    echo "  ✓ existing Caddyfile already serves /monitor — left untouched"
  else
    echo "  ⚠ no Tepna Caddyfile yet. Run the ONE tool that owns it:"
    echo "        sudo bash $(dirname "$0")/expose-monitor.sh"
    echo "    (it composes, VALIDATES, then installs — and prints a live SSE frame count)"
  fi
  systemctl enable --now caddy >/dev/null 2>&1 || true
  if systemctl is-active caddy >/dev/null; then echo "  ✓ caddy active"; else bad "caddy not active"; fi
else
  bad "caddy not in apt — install it, then run expose-monitor.sh"
fi

say "3b/5  serve the CURRENT bundles"
# /srv/tepna/app is a COPY of the repo's bundled apps, and nothing was refreshing it. It was
# populated by hand once and then silently rotted: on 2026-07-26 the served PpgDex.html was a full
# day behind the repo, and 11 bundles had never been copied at all. A stale bundle is the worst kind
# of wrong — the phone loads an app that looks right and carries last week's DSP.
bash "$(dirname "$0")/sync-apps.sh" || bad "bundle sync failed"

say "4/5  firewall note"
command -v ufw >/dev/null && ufw status | head -2 | sed 's/^/  /' || echo "  (ufw not installed — nothing blocking)"

say "5/5  result"
echo "  capture : $(systemctl is-active tepna-capture) / $(systemctl is-enabled tepna-capture 2>/dev/null)"
echo "  web     : $(systemctl is-active caddy 2>/dev/null || systemctl is-active tepna-web 2>/dev/null)"
served=(/srv/tepna/app/*.html); [ -e "${served[0]}" ] || served=()
echo "  apps    : ${#served[@]} file(s) in /srv/tepna/app"
echo
echo "  Open  http://vigil.local/   — and ALWAYS use that name, never the IP:"
echo "  browser storage is per-origin, so the IP would be a second, separate history."
if [ "$FAILS" != 0 ]; then
  echo
  echo "  ✗ $FAILS step(s) FAILED — read each ✗ above. The other steps are done."
  exit 1
fi
