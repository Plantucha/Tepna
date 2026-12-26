---
bump: patch
type: fixed
brief: none

**A stored ring pull that lost something now says so, and one lost session does not cost the others.**

The ring, `pull_session.py`:

- A session that gives no reply to START costs itself only. The ledger gets a FAILED row.
- Two such sessions in a row stop the pass. A dead link does not cost 20 s for each session.
- A late START reply does not give its size to the next session.
- A session list that is cut gives one warning, with the declared count and the read count.
- The CLI exits 1 when a session was lost. It exited 0 before.

The drain, `oxy_inventory.py`: only COMMITTED retires a session. A VERIFIED row did also, and no later pass
with `new` repaired that session.

The capture daemon publishes `incomplete`, and the drain text names the first loss. The ring pull button of
the monitor shows a pull that is not whole.

A pass that left data on the ring is no longer a completed pull:

- The box does not go quiet about that ring. This covers a ring that never appeared and a session that gave no
  reply. A loss that repeats on each pass does not change this state.
- A ring that never appeared is a failed attempt in the power ledger. It was a success before, so the box did
  not try that ring again on the next event.
- Such a failed attempt now counts toward the retry pause. That pause of up to 30 minutes can delay the next
  event pull. The event is not lost, because the box reads the pause before it marks the event as used.
