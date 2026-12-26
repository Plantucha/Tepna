#!/usr/bin/env bash
# tepna-capture — deploy/enable-metrics.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# KEEP A HISTORY OF THE DAEMON'S /metrics ON THE BOX, and draw it. The owner runs it in DAYTIME, with no
# device recording:
#   sudo bash enable-metrics.sh               # Prometheus from the Ubuntu archive
#   sudo bash enable-metrics.sh --grafana     # Prometheus and Grafana, with one dashboard
#   sudo bash enable-metrics.sh --dry-run     # print what would change; write and install nothing
#   sudo bash enable-metrics.sh --remove      # take out both; the recorded history stays on disk
#
# WHAT IT DOES, IN ORDER:
#   1. Pre-flight: every input exists and the daemon answers on /metrics.
#   2. The recording guard (seal_guard.py): it REFUSES while a device-capture file changed in the last
#      15 minutes. A package install loads the disk and the CPU of a box that must not miss a sample.
#   3. The configuration goes in BEFORE the package. The package starts Prometheus at once, and its
#      default listens on every address. The drop-in binds 127.0.0.1:9090 and sets the limits.
#   4. The package, without its recommended node exporter, which listens on every address too.
#   5. Grafana, only with --grafana. Ubuntu does not package it, so this adds the apt source of Grafana
#      Labs. The key must match the fingerprint below, or nothing of Grafana is installed. A pin limits
#      that source to the one package `grafana`.
#   6. Confirmation from Prometheus itself: `up{job="tepna"}` is 1.
# --remove runs the same recording guard first, because a removal is a package step too.
#
# IT NEVER RESTARTS THE CAPTURE DAEMON, and it changes no file of the daemon. Nothing it installs
# listens beyond loopback. Read it from another computer through a tunnel:
#   ssh -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 <the box>
#
# Exit 0 = confirmed · 1 = not root · 2 = usage · 3 = an input is absent · 4 = a step failed ·
# 5 = a recording is in progress, or the guard could not tell (nothing changed) · 7 = unconfirmed.
#
# Test seams (tests/test_enable_metrics.py): TEPNA_METRICS_ETC, TEPNA_METRICS_APP, TEPNA_METRICS_PY,
# TEPNA_METRICS_CAPTURES, TEPNA_METRICS_CONFIG, TEPNA_METRICS_WAIT. TEPNA_METRICS_ETC also stands in for root.
set -uo pipefail

DRY=0
GRAFANA=0
REMOVE=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --grafana) GRAFANA=1 ;;
    --remove) REMOVE=1 ;;
    *) echo "usage: sudo bash $0 [--grafana] [--dry-run] | --remove"; exit 2 ;;
  esac
done
if [ "$REMOVE" = 1 ] && [ "$#" -gt 1 ]; then echo "--remove stands alone"; exit 2; fi

ETC="${TEPNA_METRICS_ETC:-/etc}"
APP="${TEPNA_METRICS_APP:-/opt/tepna/capture-host}"
PY="${TEPNA_METRICS_PY:-$APP/.venv/bin/python}"
CAPTURES="${TEPNA_METRICS_CAPTURES:-/srv/tepna/captures}"
CONFIG="${TEPNA_METRICS_CONFIG:-$APP/config.yaml}"
WAIT="${TEPNA_METRICS_WAIT:-60}"
GUARD_MIN=15
GUARD_NEEDS=("$PY" "$APP/deploy/seal_guard.py" "$CAPTURES" "$CONFIG")
SRC="$APP/deploy/metrics"
DAEMON=http://127.0.0.1:8760/metrics
PROM=http://127.0.0.1:9090
GRAFANA_KEY_URL=https://apt.grafana.com/gpg.key
GRAFANA_SIGNER=B53AE77BADB630A683046005963FA27710458545

if [ -z "${TEPNA_METRICS_ETC:-}" ] && [ "$(id -u)" != 0 ]; then echo "run with sudo: sudo bash $0"; exit 1; fi

# An apt run may ask needrestart to restart services. None of them may be the capture daemon.
export NEEDRESTART_SUSPEND=1 DEBIAN_FRONTEND=noninteractive

PROM_CONF="$ETC/prometheus/tepna.yml"
PROM_DROPIN="$ETC/systemd/system/prometheus.service.d/tepna.conf"
GRAF_DROPIN="$ETC/systemd/system/grafana-server.service.d/tepna.conf"
GRAF_KEY="$ETC/apt/keyrings/grafana.asc"
GRAF_LIST="$ETC/apt/sources.list.d/grafana.list"
GRAF_PIN="$ETC/apt/preferences.d/tepna-grafana"
GRAF_SOURCE="$ETC/grafana/provisioning/datasources/tepna.yaml"
GRAF_PROVIDER="$ETC/grafana/provisioning/dashboards/tepna.yaml"
GRAF_BOARD="$ETC/grafana/tepna/capture.json"

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
LEFT=""  # what a failure from here on leaves behind, and how to end that state
die() { echo "  ✗ $*"; [ -z "$LEFT" ] || echo "  $LEFT"; exit 4; }
present() { if [ -e "$1" ]; then echo "  ✓ $1"; else echo "  ✗ ABSENT: $1"; return 1; fi; }
guard() {
  local rc
  "$PY" "$APP/deploy/seal_guard.py" "$CAPTURES" "$GUARD_MIN" "$CONFIG"; rc=$?
  [ "$rc" = 0 ] && return
  echo "    Not proven quiet (exit $rc), so nothing was changed. Run it again after the night closes."
  exit 5
}
put() { install -D -m 0644 "$1" "$2" || die "could not install $2"; echo "  ✓ $2"; }

if [ "$REMOVE" = 1 ]; then
  say "the recording guard — a removal is a package step too"
  fail=0
  for p in "${GUARD_NEEDS[@]}"; do present "$p" || fail=1; done
  [ "$fail" = 0 ] || { echo "  The guard cannot look, so nothing was changed."; exit 3; }
  guard
  say "remove — the services, the packages and every file this script installed"
  failed=0
  for u in grafana-server prometheus; do
    if systemctl cat "$u.service" >/dev/null 2>&1; then
      systemctl disable --now "$u.service" || { echo "  ✗ could not stop $u"; failed=1; }
    fi
  done
  for p in grafana prometheus; do
    if dpkg -s "$p" >/dev/null 2>&1; then
      apt-get remove -y "$p" || { echo "  ✗ could not remove the package $p"; failed=1; }
    fi
  done
  # The drop-in goes only after the package: without it, a service that still exists would listen on
  # every address at its next start.
  if [ "$failed" = 1 ]; then echo "  The configuration stays, so nothing left behind can listen beyond loopback."; exit 4; fi
  rm -f "$PROM_CONF" "$PROM_DROPIN" "$GRAF_DROPIN" "$GRAF_KEY" "$GRAF_LIST" "$GRAF_PIN" "$GRAF_SOURCE" "$GRAF_PROVIDER" "$GRAF_BOARD" \
    || die "could not remove a configuration file"
  systemctl daemon-reload || die "daemon-reload failed"
  echo "  ✓ removed. The history stays in /var/lib/prometheus and /var/lib/grafana."
  exit 0
fi

say "1/6  pre-flight — every input, named when it is absent"
fail=0
need=("${GUARD_NEEDS[@]}" "$SRC/prometheus.yml" "$SRC/prometheus-dropin.conf")
[ "$GRAFANA" = 1 ] && need+=("$SRC/grafana-dropin.conf" "$SRC/grafana-apt-pin" "$SRC/grafana-datasource.yaml" "$SRC/grafana-dashboards.yaml" "$SRC/grafana-dashboard.json")
for p in "${need[@]}"; do present "$p" || fail=1; done
tools=(curl apt-get systemctl)
[ "$GRAFANA" = 1 ] && tools+=(gpg)
for c in "${tools[@]}"; do
  command -v "$c" >/dev/null || { echo "  ✗ ABSENT: the command $c"; fail=1; }
done
body=$(curl -fsS -m 10 "$DAEMON" 2>/dev/null)
case "$body" in
  *tepna_heartbeat_ms*) echo "  ✓ the daemon answers on $DAEMON" ;;
  *) echo "  ✗ ABSENT: the daemon's metrics at $DAEMON"; fail=1 ;;
esac
[ "$fail" = 0 ] || { echo "  Nothing was changed."; exit 3; }

say "2/6  the recording guard — no DEVICE-CAPTURE file changed in the last ${GUARD_MIN} min"
guard

if [ "$DRY" = 1 ]; then
  say "dry run — nothing below was done"
  echo "  would write   $PROM_CONF"
  echo "  would write   $PROM_DROPIN"
  echo "  would install prometheus from the Ubuntu archive"
  if [ "$GRAFANA" = 1 ]; then
    for p in "$GRAF_KEY" "$GRAF_PIN" "$GRAF_LIST" "$GRAF_DROPIN" "$GRAF_SOURCE" "$GRAF_PROVIDER" "$GRAF_BOARD"; do echo "  would write   $p"; done
    echo "  would install grafana from apt.grafana.com"
  fi
  exit 0
fi

say "3/6  the configuration of Prometheus, before the package"
put "$SRC/prometheus.yml" "$PROM_CONF"
put "$SRC/prometheus-dropin.conf" "$PROM_DROPIN"
systemctl daemon-reload || die "daemon-reload failed"

say "4/6  Prometheus"
apt-get update || die "apt-get update failed"
apt-get install -y --no-install-recommends prometheus || die "the package prometheus did not install"
systemctl enable prometheus.service || die "could not enable prometheus"
systemctl restart prometheus.service || die "could not start prometheus — read: journalctl -u prometheus -n 50"

say "5/6  Grafana"
if [ "$GRAFANA" = 0 ]; then
  echo "  — not asked for. Prometheus has a page of its own; --grafana adds the dashboard."
else
  tmp=$(mktemp) || die "no temporary file"
  trap 'rm -f "$tmp"' EXIT
  curl -fsS -m 30 -o "$tmp" "$GRAFANA_KEY_URL" || die "could not read the key of the Grafana source"
  # Every primary key in the file must be the pinned one: apt trusts each key that the file holds.
  got=$(gpg --batch --show-keys --with-colons "$tmp" 2>/dev/null | awk -F: '$1=="pub"{p=1} p&&$1=="fpr"{print $10;p=0}')
  [ "$got" = "$GRAFANA_SIGNER" ] || die "the key is not the pinned key (got: ${got:-none}). Nothing of Grafana was installed."
  LEFT="The apt source of Grafana stays on the box. A second run with --grafana completes it; --remove takes out Grafana and Prometheus."
  put "$tmp" "$GRAF_KEY"
  put "$SRC/grafana-apt-pin" "$GRAF_PIN"
  mkdir -p "$(dirname "$GRAF_LIST")" || die "could not create the apt source folder"
  echo "deb [signed-by=/etc/apt/keyrings/grafana.asc] https://apt.grafana.com stable main" > "$GRAF_LIST" || die "could not write $GRAF_LIST"
  put "$SRC/grafana-dropin.conf" "$GRAF_DROPIN"
  apt-get update || die "apt-get update failed"
  apt-get install -y --no-install-recommends grafana || die "the package grafana did not install"
  put "$SRC/grafana-datasource.yaml" "$GRAF_SOURCE"
  put "$SRC/grafana-dashboards.yaml" "$GRAF_PROVIDER"
  put "$SRC/grafana-dashboard.json" "$GRAF_BOARD"
  systemctl daemon-reload || die "daemon-reload failed"
  systemctl enable grafana-server.service || die "could not enable grafana-server"
  systemctl restart grafana-server.service || die "could not start grafana-server — read: journalctl -u grafana-server -n 50"
fi

say "6/6  the answer of each service (up to ${WAIT} s)"
ok=0
for _ in $(seq "$WAIT"); do
  # `"value":[<time>,"1"]` — a target that is down answers "0", and one not scraped yet answers no value.
  if curl -fsS -m 5 -G --data-urlencode 'query=up{job="tepna"}' "$PROM/api/v1/query" 2>/dev/null | grep -qE '"value":\[[0-9.]+,"1"\]'; then ok=1; break; fi
  sleep 1
done
[ "$ok" = 1 ] || { echo "  ✗ UNCONFIRMED — Prometheus did not report a scrape of the daemon."; echo "    Read: journalctl -u prometheus -n 50"; exit 7; }
echo "  ✓ Prometheus scrapes the daemon"
if [ "$GRAFANA" = 1 ]; then
  ok=0
  for _ in $(seq "$WAIT"); do
    if curl -fsS -m 5 http://127.0.0.1:3000/api/health 2>/dev/null | grep -q '"database": *"ok"'; then ok=1; break; fi
    sleep 1
  done
  [ "$ok" = 1 ] || { echo "  ✗ UNCONFIRMED — Grafana did not answer."; echo "    Read: journalctl -u grafana-server -n 50"; exit 7; }
  echo "  ✓ Grafana answers. The first login is admin / admin, and it asks for a new password."
fi
cat <<'TXT'

  Open a tunnel from your computer:
    ssh -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 <the box>
  Prometheus is then at http://127.0.0.1:9090 and Grafana, when installed, at http://127.0.0.1:3000.
  To take it out: sudo bash enable-metrics.sh --remove
TXT
