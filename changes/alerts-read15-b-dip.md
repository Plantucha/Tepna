---
bump: patch
type: fixed
---
An alert email address must hold no space, control or format character of Unicode. Four such characters passed before.

The extra alert addresses use the `-mail` topic only when the webhook is an ntfy topic. On another webhook the box sends no such post and says one time in the log that these addresses get no email.

The update-streak alert reads a start past the range of the clock as unknown. It raised an error before.

The box drops a saved quiet-state stamp that is not a finite number at a restart.
