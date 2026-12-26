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

## The check before a stamp

`stamp` reads a new text with the writing rules of `tools/ste-lint.mjs` before it sends a hash. A text with a
finding gets no stamp and exit 2, and the tool names the lines. Repair the text, then stamp it. No edit can
repair a text after its stamp.

Some texts got their stamps before this check. The PR gate reads each new Markdown file with the same rules.
It lets a text of this folder keep its findings only when the stamps of two authorities verify over its bytes.
Each stamp must also show a time before 2026-12-26 00:00 UTC, so no later text gets this exception.
The gate names each such text in its output.

## The upgrade batch

Run `node tools/pre-statement-stamp.mjs upgrade` once a day at most. It upgrades every pending `.ots` in this
folder. Commit all the upgraded proofs in one PR, so the queue carries one extra PR a day at most.

## Check the stamps

```sh
node tools/pre-statement-stamp.mjs verify            # every text in this folder, no network
node tools/pre-statement-stamp.mjs verify FILE       # one text
node tools/pre-statement-stamp.mjs verify --json     # the tepna.verdict/1 object alone
node tools/pre-statement-stamp.mjs verify --bitcoin  # also check each claimed block header (sends the block heights only)
ots verify FILE.ots                                  # the block and its time (asks a local Bitcoin node)
openssl ts -reply -in FILE.digicert.tsr -text        # the stamp as the service signed it
```

`verify` checks each service stamp with `openssl ts -verify` against the file as it is now, and prints the
stamp time. It reads the organization in the certificate that signed each stamp. A text passes only when two
different organizations signed verified stamps, and each file name matches its pinned organization:
`digicert` is "DigiCert, Inc." and `sectigo` is "Sectigo Limited". Two files from one company do not pass.

`verify` parses the whole `.ots` proof. It starts from the SHA-256 of this file, runs every operation in the
proof and reads every attestation. A byte after the end of the proof, an unknown operation or a field over
the format limits is a refusal. A Bitcoin attestation names a block height and the value that must be the
merkle root of that block.

With `--bitcoin`, the tool gets that block header from two explorers. The two
explorers must give the same header. The tool checks the hash of the header, its proof of work and its
merkle root against the proof.

Exit 0 is a pass. Exit 1 is a stamp that does not hold. Exit 2 is a stamp that the tool
cannot read, or no `openssl` program: the tool could not look.

## What a stamp does not prove

- A stamp proves that the text existed at that time. It does not prove that the read came after it. The
  order above, and the commit of the text before the read, carry that claim.
- A stamp does not prove that the text is the only pre-statement for that read. A reader checks the folder
  history for an earlier text on the same read.
- The offline `.ots` check does not prove that the block exists. It proves only that the proof is well
  formed and starts from this file. `verify --bitcoin` or `ots verify` checks the block.
- `verify --bitcoin` trusts two public explorers to report the header of the main chain. The work check
  makes a false header expensive, not impossible. A local Bitcoin node with `ots verify` removes that trust.
- A pinned organization is the name in a certificate that a trusted root signed. The check trusts the roots
  in the system store to issue that name only to that company.
- `openssl ts -verify` uses the certificate store of the system at the time of the check. A service
  certificate that expired later can make an old stamp fail that check, and the stamp time still prints.
