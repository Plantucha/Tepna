#!/usr/bin/env bash
# tepna-capture — tepna-wifi.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# NOPASSWD-sudo helper: bring the box's Wi-Fi UPLINK up or down. Scanning, associating and DHCP all
# need root, and this exists as a tiny fixed-surface helper rather than a blanket grant on
# wpa_supplicant/dhcpcd — the same reasoning as tepna-rssi.sh.
#
#   DEPLOY ROOT-OWNED (never grant sudo on the in-repo copy — it sits on a user-writable mount):
#     sudo install -D -o root -g root -m0755 <repo>/capture-host/tepna-wifi.sh \
#          /usr/local/lib/tepna/tepna-wifi.sh
#   sudoers:  <user> ALL=(root) NOPASSWD: /usr/local/lib/tepna/tepna-wifi.sh
#
#   scan      the `wpa_cli scan_results` text
#   join      two lines on stdin: the network name in hex, then the 64-hex key, or the word OPEN
#   leave     end OUR supplicant, release the address, link down
#   status    the `wpa_cli status` text and the address. It starts nothing
#
# 🔴 THE NAME AND THE KEY COME ON STDIN, NEVER AS ARGUMENTS. Each local user can read the arguments of a
# process in /proc/<pid>/cmdline. The name arrives as HEX and the key as hex too, so no byte of them can
# add a line to the config that root starts a supplicant on.
#
# ⚠️ THIS IS THE UPLINK, NOT THE EZ-SHARE HARVEST. The harvest runs its OWN supplicant against the SD
# card's AP (tepna-cpap-wifi.sh) with its own control directory; two supplicants sharing one
# ctrl_interface break each other (cpap_harvest's header records that at length). The harvest must be
# suspended before this one runs — one radio, one owner at a time.
set -uo pipefail
umask 077
export LC_ALL=C      # a range such as [a-f] must hold these letters only, in each locale

# 🔴 A FOLDER THAT ONLY ROOT CAN WRITE, IN A PARENT THAT ONLY ROOT CAN WRITE. The supplicant runs as root
# and does what its config says. In a folder of the service user, that user can put another config in place.
#   • NOT below /srv/tepna: the service user owns that parent, so it can exchange the folder.
#   • NOT /run: this helper runs through `sudo -n` INSIDE the sandbox of the daemon, because sudo makes no
#     new mount namespace. ProtectSystem=strict makes /run read-only there, also for root. Measured on
#     vigil 2026-08-30: "/run/tepna-uplink.conf: Read-only file system".
#   • NOT /tmp: PrivateTmp=yes takes it away when the daemon stops, and an ssh shell sees another one.
# deploy/enable-clock-control.sh makes the folder, and its drop-in opens it with ReadWritePaths. This
# script makes no folder: inside the sandbox it cannot.
RUNDIR=/var/lib/tepna-uplink
IFACE=wlp1s0
SOCK_TRIES=10 SOCK_S=0.4      # the poll for the control socket: tries, and the gap between them
SCAN_S=3                      # let the scan fill before we read its results
SETTLE_S=1                    # after `terminate`, before the next start
ASSOC_TRIES=30 ASSOC_S=1      # the poll for the association
# The seams of the tests. Root ignores them, as in tepna-cpap-wifi.sh. The waits are real waits for real
# radios: with a stand-in supplicant one test alone took 31 s (measured 2026-10-05).
if [ "$EUID" -ne 0 ]; then
  RUNDIR="${TEPNA_WIFI_RUNDIR:-$RUNDIR}"
  IFACE="${TEPNA_WIFI_IFACE:-$IFACE}"
  SOCK_S="${TEPNA_WIFI_SOCK_S:-$SOCK_S}"
  SCAN_S="${TEPNA_WIFI_SCAN_S:-$SCAN_S}"
  SETTLE_S="${TEPNA_WIFI_SETTLE_S:-$SETTLE_S}"
  ASSOC_S="${TEPNA_WIFI_ASSOC_S:-$ASSOC_S}"
else
  export PATH=/usr/sbin:/usr/bin:/sbin:/bin
fi
CTRL="$RUNDIR/ctrl"
CONF="$RUNDIR/uplink.conf"

die() { echo "$1" >&2; exit "${2:-1}"; }

# True only for a real folder of ours that nobody else can enter.
ours() { [ -d "$RUNDIR" ] && [ ! -L "$RUNDIR" ] && [ -O "$RUNDIR" ] && [ "$(stat -c %a -- "$RUNDIR")" = 700 ]; }
need_folder() {
  ours || die "$RUNDIR is absent, or it is not a folder of root with mode 0700: run deploy/enable-clock-control.sh" 7
}

# `-p` is the socket folder of the server and `-s` that of the client. Without `-p`, wpa_cli finds the
# SYSTEM supplicant and talks to the wrong one. Without `-s`, the reply socket goes to /tmp, and the /tmp
# of the daemon is not that of an ssh shell.
wcli() { ours && wpa_cli -p "$CTRL" -s "$CTRL" -i "$IFACE" "$@" 2>/dev/null; }
# KEYED ON THE OUTPUT TOO: `wpa_cli` can exit 0 and print nothing when the control socket is gone.
alive() { wcli status | grep '^wpa_state=' >/dev/null; }
associated() { wcli status | grep '^wpa_state=COMPLETED' >/dev/null; }

# 🔴 THE INTERFACE COMES UP FIRST, ALSO WHEN A SUPPLICANT ANSWERS. A live control socket proves that a
# SUPPLICANT EXISTS. It does not prove that the radio is on, and the `stop` of the card harvest takes the
# link down while ours goes on. A scan on a DOWN radio gives `ok:true` with an empty list, and that reads
# as "no networks in range". Measured on vigil 2026-08-30: three such scans, then 15 networks.
link_up() { ip link set "$IFACE" up || die "cannot bring up $IFACE" 2; }

# usage: start_supplicant <network block, or nothing for a scan>
# THE CONFIG IS WRITTEN FRESH ON EACH START, AND IT GOES AWAY AFTER IT. The supplicant reads it once,
# before it goes to the background. No later start can then use old text, and no key stays on the disk here.
#
# WHAT BRINGS THE UPLINK BACK. The supplicant is a child of the daemon's unit, and that unit sets no
# KillMode, so a stop of the daemon ends the supplicant too. NOTHING starts the uplink again after that:
# `resume_after_harvest` joins only when that same harvest suspended it. A person presses Connect, and
# the daemon then sends the key that it remembers in wifi-uplink.json.
start_supplicant() {
  trap 'rm -f "$CONF" || die "$CONF can still hold the Wi-Fi key; delete it by hand" 8' EXIT
  rm -f "$CONF"
  printf 'ctrl_interface=%s\nctrl_interface_group=0\n%s\n' "$CTRL" "${1:-}" > "$CONF" || die "cannot write $CONF" 3
  # The exit code does not decide: an instance that runs already also exits non-zero. The poll decides.
  wpa_supplicant -B -i "$IFACE" -c "$CONF" >/dev/null 2>&1
  rm -f "$CONF"
  for _ in $(seq 1 "$SOCK_TRIES"); do
    alive && return 0
    sleep "$SOCK_S"
  done
  die "supplicant did not create a control socket on $IFACE" 3
}

[ $# -eq 1 ] || die "usage: tepna-wifi.sh {scan|join|leave|status}   (join reads the name and the key on stdin)" 64
case "$1" in
  scan)
    need_folder
    link_up
    alive || start_supplicant
    wcli scan >/dev/null
    sleep "$SCAN_S"
    wcli scan_results
    ;;
  join)
    IFS= read -r ssid || die "no network name (ssid) on stdin" 4
    IFS= read -r key || die "no key on stdin: 64 hex characters, or the word OPEN" 5
    [[ "$ssid" =~ ^([0-9a-f]{2}){1,32}$ ]] || die "the network name (ssid) must be 1 to 32 bytes in hex" 4
    # An UNQUOTED ssid is hex, and an unquoted psk is the derived key.
    if [ "$key" = OPEN ]; then
      auth='key_mgmt=NONE'
    elif [[ "$key" =~ ^[0-9a-fA-F]{64}$ ]]; then
      auth="psk=$key"
    else
      die "the key must be 64 hex characters (derive it with wpa_passphrase), or the word OPEN" 5
    fi
    need_folder
    # Restart cleanly onto the new config rather than reconfiguring in place: a stale association to a
    # previous network is exactly the state a "connect" button must not leave behind. An old supplicant
    # that goes on would answer COMPLETED for the OLD network, so it must be gone first.
    if alive; then
      wcli terminate >/dev/null
      sleep "$SETTLE_S"
      for _ in $(seq 1 "$SOCK_TRIES"); do alive || break; sleep "$SOCK_S"; done
      ! alive || die "the supplicant of the network before did not end" 3
    fi
    link_up
    start_supplicant "$(printf 'network={\n\tssid=%s\n\t%s\n}' "$ssid" "$auth")"
    for _ in $(seq 1 "$ASSOC_TRIES"); do
      associated && break
      sleep "$ASSOC_S"
    done
    associated || die "did not associate" 6
    dhcpcd -n "$IFACE" >/dev/null 2>&1 || dhcpcd "$IFACE" >/dev/null 2>&1 || true
    ip -br addr show "$IFACE"
    ;;
  leave)
    wcli terminate >/dev/null
    dhcpcd -k "$IFACE" >/dev/null 2>&1 || true
    ip addr flush dev "$IFACE" >/dev/null 2>&1 || true
    ip link set "$IFACE" down >/dev/null 2>&1 || true
    echo "down"
    ;;
  status)
    # Nothing here STARTS a supplicant. A question about the uplink that brings the uplink up is not a
    # question, and would fight the harvest for the radio. No answer at all still gives a state.
    st="$(wcli status || true)"
    [ -n "$st" ] || st="wpa_state=INTERFACE_DISABLED"
    printf '%s\n' "$st"
    ip -br addr show "$IFACE" 2>/dev/null || true
    ;;
  *)
    die "usage: tepna-wifi.sh {scan|join|leave|status}" 64
    ;;
esac
