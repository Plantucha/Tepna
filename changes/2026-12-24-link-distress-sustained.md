---
bump: patch
type: fixed
brief: none
---

The radio check measures how long a reconnect storm held, from the first sample above the limit to the last reconnect. Before, it used the length of the history. Nine reconnects in four minutes then gave the state `distressed` for a link that was calm for the rest of the hour.

The files of one night on one adapter now make one night of history. Three files of one evening counted as three nights. The history and the live rate count reconnects in the same way. A link that was down for the whole hour has the state `unknown` and the reason `link-down`.
