#!/usr/bin/env bash
# tepna-capture — deploy/expose-monitor.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
# Put apps + monitor + captures on the LAN at one origin, behind browser-native auth.
#   sudo bash expose-monitor.sh [--drop-edits]
#
# It writes the WHOLE file, so a line that somebody added by hand is lost. It names each such line and
# stops; --drop-edits goes on without them.
#
# WRITES ATOMICALLY: composes to a temp file, validates THAT, and only then replaces the live config.
# The previous version overwrote /etc/caddy/Caddyfile first and validated after — so a syntax error left
# the box with a broken config it could not reload, while printing "reverting" and reverting nothing.
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo: sudo bash $0"; exit 1; }
DROP=0
case "$#:${1:-}" in
  0:) ;;
  1:--drop-edits) DROP=1 ;;
  *) echo "usage: sudo bash $0 [--drop-edits]"; exit 1 ;;
esac
LIVE="${TEPNA_CADDYFILE:-/etc/caddy/Caddyfile}"

# Caddy renamed `basicauth` -> `basic_auth` in 2.8. Pick by version rather than assuming.
VER="$(caddy version 2>/dev/null | awk '{print $1}' | tr -d v)"
MAJ="${VER%%.*}"; REST="${VER#*.}"; MIN="${REST%%.*}"
if [ "${MAJ:-2}" -gt 2 ] || { [ "${MAJ:-2}" -eq 2 ] && [ "${MIN:-0}" -ge 8 ]; }; then
  AUTHDIR=basic_auth; else AUTHDIR=basicauth; fi
echo "  caddy $VER -> using '$AUTHDIR'"

echo
echo "The control API (bond/forget/pull/settings/storage/clock) has no auth of its own, and"
echo "monitor.html sends no token — so a token would lock the UI out of its own buttons. Caddy auth"
echo "works because the BROWSER holds the credentials; your phone asks once and remembers."
read -rp "Username [vigil]: " U; U="${U:-vigil}"
# The name goes into the Caddyfile as one bare word, and `:` ends a user name in HTTP basic auth.
case "$U" in *[!A-Za-z0-9._@-]*) echo "  ✗ use letters, digits and . _ @ - in the username"; exit 1;; esac
# IFS= keeps a space at either end: the browser sends it, so the hash must hold it.
IFS= read -rsp "Password (empty = NO auth, full LAN control + all health data readable): " P; echo

AUTH=""
if [ -n "$P" ]; then
  # On standard input, never as an argument: every user of the box can read an argument in the process
  # list. `printf` is a shell builtin, so it starts no process that would show it.
  H="$(printf '%s\n' "$P" | caddy hash-password 2>/dev/null)" || { echo "  ✗ hash-password failed"; exit 1; }
  case "$H" in \$2*) ;; *) echo "  ✗ hash-password gave no bcrypt hash — nothing written"; exit 1;; esac
  AUTH="$AUTHDIR { $U $H }"
  echo "  ✓ bcrypt hashed; plaintext stored nowhere"
else
  echo "  ⚠ NO AUTH"
fi

TMP="$(mktemp)" || { echo "  ✗ mktemp failed — nothing written"; exit 1; }
# Composed by python, NOT a shell heredoc: a bcrypt hash is full of '$' and an unquoted heredoc would
# expand $2a/$14 as shell variables and silently corrupt it.
AUTH="$AUTH" python3 - "$TMP" <<'PY'
import os, sys
auth = os.environ.get("AUTH", "").strip()
auth_block = ("\n\t" + auth.replace(" { ", " {\n\t\t").replace(" }", "\n\t}") + "\n") if auth else ""
# ONE TEXT FOR BOTH SITES: the password, the proxy to the control API, and the encoder. Each site is
# this text plus its own routes, so a site cannot serve the API and lose the password.
def site(address, own, last=""):
    return f"""{address} {{{auth_block}
\t# Control API. flush_interval -1 disables buffering — without it the live SSE waveform stream
\t# (/api/stream/_all) sits in Caddy's buffer and the scope never paints.
\thandle /api/* {{
\t\treverse_proxy 127.0.0.1:8760 {{
\t\t\tflush_interval -1
\t\t}}
\t}}
\t# handle_path (not handle) strips the prefix, so webmon still sees "/" and serves monitor.html.
\thandle_path /monitor* {{
\t\treverse_proxy 127.0.0.1:8760 {{
\t\t\tflush_interval -1
\t\t}}
\t}}
{own}\t# gzip everything EXCEPT text/event-stream, by naming the text subtypes instead of using text/*.
\t# This is not a nicety. Caddy's encoder buffers until a deflate block fills, and an SSE stream never
\t# ends — so a bare `encode gzip` (whose default match includes text/*) held the live waveform
\t# hostage. Measured on the box 2026-07-26: /api/stream/ecg delivered 0 frames in 30 s to a
\t# gzip-capable client vs 15 in 8 s without gzip, and /api/stream/_all arrived in 26-second clumps —
\t# the "judder" that looked like BLE frame batching. flush_interval -1 above unbuffers the PROXY;
\t# this unbuffers the ENCODER. Both are needed, and fixing only one looks like fixing neither.
\t# text/javascript is listed because Go maps .js to text/javascript, not application/javascript.
\tencode gzip {{
\t\tmatch {{
\t\t\theader Content-Type text/html*
\t\t\theader Content-Type text/css*
\t\t\theader Content-Type text/plain*
\t\t\theader Content-Type text/csv*
\t\t\theader Content-Type text/javascript*
\t\t\theader Content-Type application/json*
\t\t\theader Content-Type application/javascript*
\t\t\theader Content-Type image/svg+xml*
\t\t}}
\t}}
{last}}}
"""


APPS = """\t# The recordings, so a Dex can be pointed at a night from a phone. READ-ONLY by construction:
\t# file_server never writes, and nothing on this path can reach capture.py.
\thandle_path /captures* {
\t\troot * /srv/tepna/captures
\t\tfile_server browse
\t}
\thandle {
\t\troot * /srv/tepna/app
\t\t# REVALIDATE, never guess. With no Cache-Control a browser may reuse a page for a fraction of its age
\t\t# without asking (heuristic freshness), so after a deploy it kept serving the old bundles
\t\t# (2026-09-26). no-cache still caches; it asks first, and file_server's ETag answers 304 when unchanged.
\t\theader Cache-Control "no-cache"
\t\tfile_server browse
\t}
"""
LOG = """\tlog {
\t\toutput file /var/log/tepna/web.log
\t}
"""
REDIRECT = """\thandle {
\t\tredir http://vigil.local{uri} permanent
\t}
"""
open(sys.argv[1], "w").write(f"""# Tepna web — apps, monitor and captures at ONE pinned origin.
#
# PIN ONE ORIGIN. localStorage/IndexedDB are per-origin, so vigil.local, localhost and the bare IP are
# three separate profiles and three separate longitudinal histories. The catch-all below redirects
# anything else rather than serving it, so a stray bookmark cannot start a second history.
{site("http://vigil.local, http://vigil", APPS, LOG)}
# Bare IP / localhost / anything else -> the pinned name, never served directly.
#
# EXCEPT /monitor and /api, which ARE served here. The pin exists because localStorage/IndexedDB
# are per-origin, so a second origin means a second longitudinal history FOR THE DEX APPS. The
# monitor holds no such state -- it renders live data from /api -- so serving it off the bare IP
# costs nothing the pin was protecting. The app root still redirects, so a stray bookmark still
# cannot start a second history.
#
# THE PASSWORD COVERS EACH SITE, and the last check proves it on each one.
#
# WHY IT'S NEEDED: vigil.local is published by avahi over mDNS, and ANDROID CHROME DOES NOT RESOLVE
# mDNS -- it returns DNS_PROBE_FINISHED_NXDOMAIN, while a Linux box with nss-mdns resolves the
# identical URL. Without this the monitor is unreachable from a phone at all.
#
# WHY THE CATCH-ALL AND NOT AN IP SITE BLOCK: eno1 is DHCP, so a hardcoded address breaks on a
# lease change. Matching here covers any address or name.
#
# ⚠ AND NO `log` DIRECTIVE HERE. /var/log/tepna is owned vigil:vigil while caddy runs as
# caddy:caddy, so that path has NEVER been writable and web.log does not exist. The pinned site
# above TOLERATES it (a periodic "write error", still serving). A SECOND failing writer does not:
# it panicked with "context: internal error: missing cancel error" and took the whole server down
# on reload, 2026-08-10. One tolerated failure is not evidence that two are safe.
{site(":80", REDIRECT)}""")
PY
# An empty file is a VALID Caddyfile that serves nothing, so the validation below cannot refuse one.
[ -s "$TMP" ] || { echo "  ✗ the config was not composed — nothing changed"; rm -f "$TMP"; exit 1; }

if ! caddy validate --config "$TMP" --adapter caddyfile >/dev/null 2>&1; then
  echo "  ✗ generated config is INVALID — live config untouched:"
  caddy validate --config "$TMP" --adapter caddyfile 2>&1 | grep -i error | head -3 | sed 's/^/    /'
  rm -f "$TMP"; exit 1
fi

# The directives of a Caddyfile, in order: no comment, no blank line, no indent. A password block is one
# fixed line, so a new password is no difference, and the loss of the block is one, and no hash is printed.
directives() {
  awk '{ $1 = $1 } /^#/ || !NF { next }
       hash { if ($0 == "}") hash = 0; next }
       /^basic_?auth .*[{]$/ || /^basic_?auth[{]$/ { hash = 1; print "(the password block)"; next }
       { print }' "$1"
}
if [ -e "$LIVE" ]; then
  if ! OLD="$(directives "$LIVE")"; then
    echo "  ✗ cannot read $LIVE — nothing changed"; rm -f "$TMP"; exit 1
  fi
  LOST="$(diff <(printf '%s\n' "$OLD") <(directives "$TMP") | sed -n 's/^< /    /p')"
  if [ -n "$LOST" ]; then
    echo "  ⚠ the live file has lines that the new file does not have:"
    printf '%s\n' "$LOST"
    if [ "$DROP" = 0 ]; then
      echo "  ✗ nothing changed. Run again with --drop-edits to lose these lines."
      rm -f "$TMP"; exit 1
    fi
  fi
  BAK="$LIVE.bak.$(date +%s)"
  cp -a "$LIVE" "$BAK" || { echo "  ✗ no backup of the live file — nothing changed"; rm -f "$TMP"; exit 1; }
  echo "  ✓ previous file kept as $BAK"
fi
install -o root -g root -m 0644 "$TMP" "$LIVE" || { echo "  ✗ install failed — not reloading"; rm -f "$TMP"; exit 1; }
rm -f "$TMP"
echo "  ✓ validated, then installed"

systemctl reload caddy || systemctl restart caddy || { echo "  ✗ caddy did not reload or restart"; exit 1; }
sleep 2
# curl reads the credentials from standard input (`-K -`), for the reason given at the hash above. In a
# curl config a quoted value escapes `\` and `"`.
K=(); [ -n "$P" ] && K=(-K -)
cred() {
  local q="${P//\\/\\\\}"
  if [ -n "$P" ]; then printf 'user = "%s:%s"\n' "$U" "${q//\"/\\\"}"; fi
}
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 6 "$@"; }
BAD=0
echo
echo "  caddy    : $(systemctl is-active caddy)"
for path in "/" "/monitor/" "/api/state" "/captures/"; do
  printf "  %-11s HTTP %s\n" "$path" "$(cred | code "${K[@]}" -H 'Host: vigil.local' "http://127.0.0.1$path")"
done
# BOTH SITES, because each serves the control API. Asking the pinned name only printed "auth enforced"
# over a bare IP that answered everyone. Only a 401 passes: a 000 reached nothing and proves nothing.
if [ -n "$P" ]; then
  for host in vigil.local 127.0.0.1; do
    open="$(code -H "Host: $host" http://127.0.0.1/api/state)"
    if [ "$open" = 401 ]; then
      printf "  ✓ %-11s no password  HTTP 401 — refused\n" "$host"
    else
      printf "  ✗ %-11s no password  HTTP %s — the password is NOT proved on this site\n" "$host" "$open"; BAD=1
    fi
    mine="$(cred | code "${K[@]}" -H "Host: $host" http://127.0.0.1/api/state)"
    [ "$mine" = 401 ] && { printf "  ✗ %-11s refuses the password you typed\n" "$host"; BAD=1; }
  done
fi

# PROVE the live stream streams. Every check above passes on a config that returns 200 and then
# delivers nothing for thirty seconds — which is precisely how the gzip stall shipped green. A status
# code is not a stream. --compressed is the point: it makes curl behave like a browser (browsers ALWAYS
# advertise gzip), and the bug was invisible to a plain curl that did not.
echo
echo "  live SSE, as a browser sees it:"
for s in _all ecg; do
  # Counting is delegated to sse-frames.sh, which is tested. Doing it inline here is what produced a
  # permanent false "0 frames": pipefail plus a deliberately timed-out curl makes the pipeline
  # non-zero every run, so an `|| N=0` fallback clobbers the real count. See that script's header.
  SSE_ERR="$(mktemp)"
  if N=$(cred | bash "$(dirname "$0")/sse-frames.sh" "http://127.0.0.1/api/stream/$s" 9 "${K[@]}" -H 'Host: vigil.local' 2>"$SSE_ERR"); then
    if [ "$N" -ge 3 ]; then
      printf "    ✓ /api/stream/%-5s %s frames in 9 s\n" "$s" "$N"
    else
      printf "    ✗ /api/stream/%-5s only %s frames in 9 s — the browser will show a frozen trace.\n" "$s" "$N"
      echo "      Something between Caddy and the client is buffering; check the 'encode' match block."
    fi
  else
    # The counter refused, so it reached no stream and counted nothing. A 0 here would name the
    # buffering fault above, which is the one diagnosis an unreached stream cannot support.
    printf "    ⊘ /api/stream/%-5s UNMEASURED — %s\n" "$s" "$(tr -d '\n' < "$SSE_ERR")"
  fi
  rm -f "$SSE_ERR"
done
exit "$BAD"
