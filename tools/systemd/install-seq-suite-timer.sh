#!/usr/bin/env bash
# SPDX-FileCopyrightText: Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# Tepna — install and enable the ordered-suite timer on the rig. THE OWNER RUNS THIS, never a session
# (the install block in tepna-seq-suite.service; board #10213 item 2). No sudo: user units only.
#
#     bash ~/Tepna/tools/systemd/install-seq-suite-timer.sh             # install, one run by hand, enable
#     bash ~/Tepna/tools/systemd/install-seq-suite-timer.sh --no-first-run   # install and enable only
#
# It closes residue row 2026-10-22-the-ordered-suite-timer-is-not-installed-on-the-rig once the timer
# shows in `systemctl --user list-timers`.
#
# WHAT IT DOES, each step idempotent, in the order of the unit's install block:
#   1. the timer's own detached worktree, ~/wt-seqsuite-timer (nobody edits there);
#   2. ~/.config/tepna/seq-suite.env, written only when absent — an existing file is left alone;
#   3. `systemctl --user link` of both units FROM THAT WORKTREE, so the units follow origin/main
#      (the service switches the worktree to origin/main at each start). A regular file of the same
#      name under ~/.config/systemd/user is refused, never overwritten;
#   4. one run by hand (about 6 minutes, measured 2026-10-20), then the verdict path is read;
#   5. daemon-reload and `enable --now` of the TIMER only. The service is never enabled.
#
# EXIT: 0 enabled · 1 a step failed · 2 refused before any change (root, absent tool, a unit-file clash).
set -euo pipefail

REPO="${TEPNA_REPO:-$HOME/Tepna}"
WT="${SEQ_SUITE_WORKTREE:-$HOME/wt-seqsuite-timer}"
ENV_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/tepna"
ENV_FILE="$ENV_DIR/seq-suite.env"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/tepna"
VERDICT="$STATE_DIR/seq-suite-verdict.json"
LOCK="/tmp/claude-$(id -u)/mutate-rig.lock"
UNITS=(tepna-seq-suite.service tepna-seq-suite.timer)

first_run=1
for arg in "$@"; do
  case "$arg" in
    --no-first-run) first_run=0 ;;
    *) echo "✗ unknown argument: $arg (accepted: --no-first-run). Nothing changed." >&2; exit 2 ;;
  esac
done

refuse() { echo "✗ $*. Nothing changed." >&2; exit 2; }

# ── pre-flight: refuse before any change ─────────────────────────────────────────────────────────
[ "$(id -u)" -ne 0 ] || refuse "run this as your own user, not root: the timer is a user unit"
command -v systemctl >/dev/null || refuse "systemctl is absent"
command -v git >/dev/null || refuse "git is absent"
systemctl --user show-environment >/dev/null 2>&1 || refuse "no user systemd manager answers (systemctl --user)"
git -C "$REPO" rev-parse --git-dir >/dev/null 2>&1 || refuse "$REPO is not a git checkout (set TEPNA_REPO)"
[ -x "$REPO/capture-host/.venv/bin/python" ] ||
  refuse "$REPO/capture-host/.venv/bin/python is absent; the service runs the suite with it"
for u in "${UNITS[@]}"; do
  dst="$UNIT_DIR/$u"
  if [ -L "$dst" ]; then
    [ "$(readlink "$dst")" = "$WT/tools/systemd/$u" ] ||
      refuse "$dst links to $(readlink "$dst"), not to $WT; unlink it by hand if it is stale"
  elif [ -e "$dst" ]; then
    refuse "$dst is a regular file; move it aside by hand if it is stale"
  fi
done
if [ -e "$WT" ] && ! git -C "$WT" rev-parse --git-dir >/dev/null 2>&1; then
  refuse "$WT exists and is not a git worktree"
fi

# ── 1 · the timer's own worktree ─────────────────────────────────────────────────────────────────
git -C "$REPO" fetch -q origin main
if [ -e "$WT" ]; then
  echo "· worktree $WT exists — kept"
else
  git -C "$REPO" worktree add -q --detach "$WT" origin/main
  echo "✓ worktree $WT at $(git -C "$WT" rev-parse --short HEAD)"
fi
for u in "${UNITS[@]}"; do
  [ -f "$WT/tools/systemd/$u" ] || { echo "✗ $WT/tools/systemd/$u is absent" >&2; exit 1; }
done

# ── 2 · the env file ─────────────────────────────────────────────────────────────────────────────
mkdir -p "$ENV_DIR" "$STATE_DIR" "$UNIT_DIR"
if [ -e "$ENV_FILE" ]; then
  echo "· $ENV_FILE exists — kept:"
  sed 's/^/    /' "$ENV_FILE"
else
  printf 'SEQ_SUITE_VERDICT=%s\nSEQ_SUITE_LOCK=%s\n' "$VERDICT" "$LOCK" >"$ENV_FILE"
  echo "✓ wrote $ENV_FILE"
fi

# ── 3 · link the units from the worktree ─────────────────────────────────────────────────────────
for u in "${UNITS[@]}"; do
  if [ -L "$UNIT_DIR/$u" ]; then
    echo "· $u already links to the worktree — kept"
  else
    systemctl --user link "$WT/tools/systemd/$u" >/dev/null
    echo "✓ linked $u → $WT/tools/systemd/$u"
  fi
done
systemctl --user daemon-reload

# ── 4 · one run by hand, read the verdict ────────────────────────────────────────────────────────
if [ "$first_run" -eq 1 ]; then
  echo "· one ordered run by hand (about 6 minutes) …"
  rc=0
  systemctl --user start tepna-seq-suite.service || rc=$?
  if [ ! -s "$VERDICT" ]; then
    echo "✗ the run wrote no verdict at $VERDICT (start exit $rc); read: journalctl --user -u tepna-seq-suite.service -n 50" >&2
    exit 1
  fi
  status=$(sed -n 's/.*"status": *"\([A-Z_]*\)".*/\1/p' "$VERDICT" | head -1)
  echo "· verdict ${status:-UNREADABLE} (start exit $rc) — $VERDICT"
  echo "  A FAIL here is the detector working; it files nothing. The timer is enabled either way."
fi

# ── 5 · enable the TIMER only ────────────────────────────────────────────────────────────────────
systemctl --user enable --now tepna-seq-suite.timer
systemctl --user list-timers tepna-seq-suite.timer --no-pager
echo "✓ tepna-seq-suite.timer enabled. Close residue row 2026-10-22-the-ordered-suite-timer-is-not-installed-on-the-rig."
