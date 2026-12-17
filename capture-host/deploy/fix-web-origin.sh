#!/usr/bin/env bash
# tepna-capture — deploy/fix-web-origin.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
# The IP answered 200-with-an-empty-body (Caddy's default for an unmatched Host), which is
# indistinguishable from "server down". Redirect it to the pinned name instead of serving a blank page.
#
# WRITES ATOMICALLY: composes to a temp file, validates THAT, and only then replaces the live config.
# It used to overwrite /etc/caddy/Caddyfile FIRST and validate after — so a syntax error left the box
# holding a config it could not reload, while the script printed "not reloading" and reverted nothing.
# That is the identical bug expose-monitor.sh's header records having fixed; this script kept it until
# 2026-08-01. A failed validation must change nothing.
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo: sudo bash $0"; exit 1; }
TMP="$(mktemp)" || { echo "  ✗ mktemp failed — not installed (nothing changed)"; exit 1; }
trap 'rm -f "$TMP"' EXIT
cat > "$TMP" <<'CADDY' || { echo "  ✗ could not write $TMP — not installed (nothing changed)"; exit 1; }
# Tepna web — the bundled Dex apps at ONE pinned origin.
#
# PIN ONE ORIGIN. localStorage/IndexedDB are per-origin, so http://vigil.local, http://localhost and
# http://<box IP> are THREE separate profiles and THREE separate longitudinal histories. Reaching
# the box by IP one day and by name the next silently splits a subject's night history in half — and a
# DHCP lease change would orphan the IP-keyed half permanently.
http://vigil.local, http://vigil {
	root * /srv/tepna/app
	file_server browse
	encode gzip
	log {
		output file /var/log/tepna/web.log
	}
}

# Anything else that reaches port 80 — the bare IP, localhost, an old bookmark — is REDIRECTED to the
# pinned name rather than served. Serving it would quietly create a second history; answering with
# Caddy's empty default (the previous behaviour) looked identical to the server being down.
:80 {
	redir http://vigil.local{uri} permanent
}
CADDY
if caddy validate --config "$TMP" --adapter caddyfile >/dev/null 2>&1; then
  if install -o root -g root -m 0644 "$TMP" /etc/caddy/Caddyfile; then
    echo "  ✓ Caddyfile valid — installed"
  else
    echo "  ✗ Caddyfile valid, but install failed — not reloading"; exit 1
  fi
else
  echo "  ✗ INVALID — not installed (nothing changed)"; exit 1
fi
# The reload, the restart and both probes decide the exit status. A config that is installed but not
# live, or an origin that answers wrong, used to print its code and still exit 0.
if ! systemctl reload caddy && ! systemctl restart caddy; then
  echo "  ✗ caddy reload and restart both failed — the new Caddyfile is installed but not live"; exit 1
fi
sleep 2
state="$(systemctl is-active caddy)"
by_name="$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 -H 'Host: vigil.local' http://127.0.0.1/)"
# Loopback with no Host header of the pinned name reaches the same `:80` block as the bare LAN IP,
# so the probe tests the redirect with no box address in this file.
by_ip="$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 http://127.0.0.1/)"
echo "  caddy: $state"
echo "  by name: HTTP $by_name"
echo "  by IP  : HTTP $by_ip (loopback, 301 = redirected to the pinned name)"
fail=0
[ "$state" = active ] || { echo "  ✗ caddy is not active"; fail=1; }
[ "$by_name" = 200 ] || { echo "  ✗ the pinned name did not answer 200"; fail=1; }
[ "$by_ip" = 301 ] || { echo "  ✗ the bare IP did not redirect (expected 301)"; fail=1; }
exit "$fail"
