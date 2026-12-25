#!/usr/bin/env bash
# tepna-capture — tepna-cpap-wifi.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# NOPASSWD-sudo helper: join the Wi-Fi SD card in the CPAP machine, and leave it again. This helper
# replaces a sudo grant on `ip`, `wpa_supplicant` and `wpa_cli`. That grant was
# wider than this job needs.
#
#   DEPLOY ROOT-OWNED (never grant sudo on the in-repo copy, which the service user can write):
#     sudo install -D -o root -g root -m0755 <repo>/capture-host/tepna-cpap-wifi.sh \
#          /usr/local/lib/tepna/tepna-cpap-wifi.sh
#   sudoers:  <user> ALL=(root) NOPASSWD: /usr/local/lib/tepna/tepna-cpap-wifi.sh
#
#   start  <iface>              two lines on stdin: the network name in hex, then the 64-hex key
#   status <iface>              the `wpa_cli status` text of OUR supplicant
#   addr   <iface> <ipv4/len>   one private address, prefix 24 to 32. NEVER a route
#   stop   <iface>              flush the address, end OUR supplicant, link down
#
# THREE RULES HOLD THE GRANT SMALL:
#   1. No path comes from the caller. This script writes the supplicant config itself.
#   2. The name and the key arrive as hex, so no byte of them can add a line to the config. They come
#      on stdin, because each local user can read the arguments of a process in /proc.
#   3. The config and the control socket are in a folder that only root can write. A folder of the
#      service user is not enough: its owner can put another file in place between two commands.
set -uo pipefail
umask 077
export LC_ALL=C      # a range such as [a-f] must hold these letters only, in each locale

# /tmp, AND NOT /run. sudo makes no new mount namespace, so this runs as root INSIDE the sandbox of the
# daemon, where ProtectSystem=strict makes /run read-only. tepna-capture.service sets PrivateTmp=yes, so
# /tmp is writable there, and its content goes when the daemon stops. /tmp is sticky: nobody can rename a folder of root. The folders of the unit's ReadWritePaths are no choice,
# because the service user owns each parent.
STATE=/tmp/tepna-cpap-wifi
SYSFS=/sys/class/net
# The seams of the tests. Root ignores them, as in tepna-sysfiles.sh.
if [ "$EUID" -ne 0 ]; then
  STATE="${TEPNA_CPAP_WIFI_STATE:-$STATE}"
  SYSFS="${TEPNA_CPAP_WIFI_SYSFS:-$SYSFS}"
else
  export PATH=/usr/sbin:/usr/bin:/sbin:/bin
fi
CTRL="$STATE/ctrl"
CONF="$STATE/card.conf"

die() { echo "$1" >&2; exit "${2:-1}"; }
usage() { die "usage: tepna-cpap-wifi.sh {start|status|stop} <iface> | addr <iface> <ipv4/len>" 64; }

# True only for a real folder that belongs to us. A link, or a folder that another user made first,
# would hand that user the config and the socket.
ours() { [ -d "$STATE" ] && [ ! -L "$STATE" ] && [ -O "$STATE" ]; }

# `-p` is the socket folder of the server and `-s` that of the client. Without `-p`, wpa_cli finds the
# SYSTEM supplicant, and `terminate` then cuts the Wi-Fi of the box.
wcli() {
  ours || { echo "no supplicant of ours: $STATE is absent or not ours" >&2; return 255; }
  wpa_cli -p "$CTRL" -s "$CTRL" -i "$iface" "$@"
}

[ $# -ge 2 ] || usage
verb="$1" iface="$2"
case "$verb" in
  start | status | stop) [ $# -eq 2 ] || usage ;;
  addr) [ $# -eq 3 ] || usage ;;
  *) usage ;;
esac
[[ "$iface" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}$ ]] || die "bad interface name" 2
# A wired port is never the card. This keeps `stop` away from the wired uplink of the box.
[ -e "$SYSFS/$iface/wireless" ] || [ -e "$SYSFS/$iface/phy80211" ] || die "$iface is not a Wi-Fi interface here" 2

case "$verb" in
  start)
    IFS= read -r ssid || die "no network name on stdin" 4
    IFS= read -r key || die "no key on stdin" 5
    [[ "$ssid" =~ ^([0-9a-f]{2}){1,32}$ ]] || die "the network name must be 1 to 32 bytes in hex" 4
    [[ "$key" =~ ^[0-9a-f]{64}$ ]] || die "the key must be 64 hex characters" 5
    [ -e "$STATE" ] || [ -L "$STATE" ] || mkdir -m 0700 "$STATE" || die "cannot make $STATE" 3
    ours || die "$STATE is not a folder of ours. Look at it, remove it by hand, and start again" 3
    # The supplicant reads the config once, before it goes to the background. The harvest logs each code
    # that is not 0, so a key that stays on the disk is announced with its path.
    trap 'rm -f "$CONF" || die "$CONF still holds the Wi-Fi key; delete it by hand" 8' EXIT
    rm -f "$CONF"
    # An UNQUOTED ssid is hex, and an unquoted psk is the derived key.
    printf 'ctrl_interface=%s\nctrl_interface_group=0\nnetwork={\n\tssid=%s\n\tpsk=%s\n\tkey_mgmt=WPA-PSK\n\tscan_ssid=1\n}\n' \
      "$CTRL" "$ssid" "$key" > "$CONF" || die "cannot write $CONF" 3
    ip link set "$iface" up || die "cannot bring up $iface" 6
    wpa_supplicant -B -i "$iface" -c "$CONF"
    ;;
  status) wcli status ;;
  addr)
    oct='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
    [[ "$3" =~ ^(10\.$oct|172\.(1[6-9]|2[0-9]|3[01])|192\.168)\.$oct\.$oct/(2[4-9]|3[0-2])$ ]] \
      || die "the address must be private IPv4 with a prefix of 24 to 32" 2
    ip addr add "$3" dev "$iface"
    ;;
  stop)
    # The address goes first, so that nothing uses a link that is half down.
    link=ok
    ip addr flush dev "$iface" || link="flush"
    wcli terminate
    rc=$?
    ip link set "$iface" down || link="down"
    # 7 is a link that we could not take down. Any other code is that of `wpa_cli terminate`, and 255
    # there is the normal answer when no supplicant of ours is up.
    [ "$link" = ok ] || die "the link of $iface did not go down cleanly ($link)" 7
    exit "$rc"
    ;;
esac
