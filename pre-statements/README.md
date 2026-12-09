<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statements and their results

A pre-statement says what a read reads, what we expect and what each outcome means. It is worth only as much
as the proof that it existed before the read. An author can set a commit date, so this folder keeps proofs
that a reader outside the fleet can check. Brief: `briefs/PRE-STATEMENT-STAMPS-2026-12-09-BRIEF.md`.

## The order

1. Write `pre-statements/YYYY-MM-DD-name.md`.
2. Stamp it: `node tools/pre-statement-stamp.mjs stamp pre-statements/YYYY-MM-DD-name.md`.
3. Commit the text with its stamps. Push them.
4. Only then run the read.
5. Write `pre-statements/YYYY-MM-DD-name.result.md` with the figures as they fell.
6. Stamp the result. Commit it with its stamps. Push them.

Nobody edits a text after its stamp. A correction is a new file, `NAME.note-N.md`, with its own stamps.
The first file stays as it is.

## The three stamps

| file | what it is | whom the reader trusts |
|---|---|---|
| `NAME.digicert.tsr`, `NAME.sectigo.tsr` | a signed RFC 3161 statement: a file with this SHA-256 existed at this time | either of two companies that do not depend on each other |
| `NAME.ots` | an OpenTimestamps proof that ties the hash into a Bitcoin transaction | no company; the chain |

Only the SHA-256 of the file leaves the machine. The two service stamps are complete at once. The Bitcoin
proof is complete when a block holds it, some hours later. Then `upgrade` fetches the block proof.

## The upgrade batch

Run `node tools/pre-statement-stamp.mjs upgrade` once a day at most. It upgrades every pending `.ots` in this
folder. Commit all the upgraded proofs in one PR, so the queue carries one extra PR a day at most.

## Check the stamps

```sh
node tools/pre-statement-stamp.mjs verify            # every text in this folder, no network
node tools/pre-statement-stamp.mjs verify FILE       # one text
node tools/pre-statement-stamp.mjs verify --json     # the tepna.verdict/1 object alone
ots verify FILE.ots                                  # the block and its time (asks a Bitcoin node or an explorer)
openssl ts -reply -in FILE.digicert.tsr -text        # the stamp as the service signed it
```

`verify` checks each service stamp with `openssl ts -verify` against the file as it is now, and prints the
stamp time. It checks that each `.ots` file names the SHA-256 of this file, and says whether the proof
reaches a block. Exit 0 is a pass. Exit 1 is a stamp that does not hold. Exit 2 is a stamp that the tool
cannot read, or no `openssl` program: the tool could not look.

## What a stamp does not prove

- A stamp proves that the text existed at that time. It does not prove that the read came after it. The
  order above, and the commit of the text before the read, carry that claim.
- A stamp does not prove that the text is the only pre-statement for that read. A reader checks the folder
  history for an earlier text on the same read.
- The offline `.ots` check does not prove that the block exists. `ots verify` checks that.
- `openssl ts -verify` uses the certificate store of the system at the time of the check. A service
  certificate that expired later can make an old stamp fail that check, and the stamp time still prints.
