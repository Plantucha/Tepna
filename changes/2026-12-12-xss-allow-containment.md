---
bump: patch
type: fixed
brief: none
---

`tools/xss-sink-gate.mjs`: an ALLOW entry now exempts only the statement a human read. Before this change, `allowedBy` exempted any statement that contained the entry's text, so a value appended to an exempt `innerHTML` line merged green. After the match, the statement may now hold only the argument list of the call that the entry names, and a `;`. Fourteen entries now hold their full reviewed statement, and one entry that covered two statements is now two entries. The full-tree scan still reports 28 exempt sinks. Six new selftest legs pin the boundary (Shrike item 1031, S2).
