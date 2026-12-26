#!/bin/bash
# SPDX-FileCopyrightText: Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# repack-daily.sh — the daily incremental repack of the primary checkout, started by
# tools/systemd/kestrel-repack-daily.service. Primary development machine only.
# Kestrel 2026-12-25, owner's word "Daily repack timer": remove loose objects that a pack already holds,
# then pack the other loose objects. Incremental (no -a): no old pack is removed and no ref moves.
cd "$HOME/Tepna" || exit 9
L="$HOME/kestrel-keep/repack-daily.log"
free_mb() { df --output=avail -BM / | tail -1 | tr -dc 0-9; }
loose_kib() { git count-objects -v 2>/dev/null | awk '/^size:/{print $2}'; }
echo "START $(date -u +%FT%TZ) free=$(free_mb)MB loose=$(loose_kib)KiB" >> "$L"
if [ "$(free_mb)" -lt 6000 ]; then echo "SKIP free under 6000MB $(date -u +%FT%TZ)" >> "$L"; exit 3; fi
git prune-packed -q >> "$L" 2>&1; echo "PRUNE_PACKED=$?" >> "$L"
git -c pack.threads=2 -c pack.windowMemory=256m repack -d -l -q >> "$L" 2>&1 &
PID=$!
while kill -0 "$PID" 2>/dev/null; do
  if [ "$(free_mb)" -lt 4500 ]; then echo "GUARD free under 4500MB: stop" >> "$L"; kill "$PID"; break; fi
  sleep 15
done
wait "$PID"; RC=$?
echo "EXIT=$RC $(date -u +%FT%TZ) free=$(free_mb)MB loose=$(loose_kib)KiB" >> "$L"
exit "$RC"
