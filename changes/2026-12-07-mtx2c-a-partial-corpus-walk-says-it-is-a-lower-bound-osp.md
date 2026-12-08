---
bump: patch
type: fixed
brief: none
---

A partial corpus walk now says it is a lower bound. `find -L` exits non-zero on an unreadable
subtree, a symlink loop or an I/O error, and it still prints what it saw. `tools/corpus-scope.mjs`
read that prefix as the root's count with no label, and a prefix of nothing read as the absent
reason for a root that is here. The walk now carries `partial` out of band, each verdict counts the
partial roots beside its total, and both printed surfaces name the lower bound. The row reason also
separates an absent root from an unreadable one. The verdict reaches the exit code through
`tools/verdict-exit.mjs`, and a run over an unparsed location doc prints its refusal instead of a
`TypeError`.
