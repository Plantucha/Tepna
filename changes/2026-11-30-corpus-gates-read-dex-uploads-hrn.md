---
bump: patch
type: fixed
---

Four `npm run check` steps read the corpus where it actually is.

`verify:residue-citations`, `verify:flag-drive`, `test:build-core` and
`verify:verdict-adoption` each spelled their own `join(repo, 'uploads', ...)`, so
a checkout whose `uploads/` is absent made them report a verdict having read no
corpus byte. Measured by Osprey on 2026-11-29 in a sparse worktree and
reproduced on 2026-11-30: exits 2, 1, 1 and 1, with `DEX_UPLOADS` set and
ignored. All four exit 0 now with no environment variable at all.

Each one enumerates from git or from a ledger and then reads from disk, which is
why only the read failed: 923 tracked trio paths listed and every read ENOENT,
864 of 3563 eligible files unreadable, 17 goldens dropped from both shape lists.

`uploads/` holds two kinds of file, so the fix is two resolvers and not one.
A RECORDING resolves through `corpusPath`, where the override REPLACES every
live root and an empty directory is still a sound absence control. A git-TRACKED
artifact resolves through `committedUploadPath`, where this checkout's copy wins
wherever it exists, so no gate is ever talked out of judging the bytes the diff
under test changed. Five legs run both over a planted tree and a decoy
override; reversing either resolver reds exactly one of them.
