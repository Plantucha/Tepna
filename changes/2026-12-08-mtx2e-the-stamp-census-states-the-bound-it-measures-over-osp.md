---
bump: patch
type: fixed
brief: none
---

The stamp-consumer census counted the files that pass its suffix test and published that count as its
population. The bound reached no reader: 1243 of 3997 tracked files on `ce7f73aa5`, with the other
2754 absent from every number. A bound nobody states is a bound nobody can falsify.

The verdict now carries the whole tree in four classes that add up to it — 1243 scanned sources, 192
bundles, 167 tripwire files and 2395 data, documentation and binary files — with a histogram of every
extension the bound turned away. A bundle inlines a source the census already reads, so it is a build
output of a counted file.

The tripwire is the falsifiable half. It reads each file outside the scanned suffixes under the
census's own two predicates, and a hit is a verdict finding that names the file, because the remedy is
one entry in the suffix list. The tree reads 0 hits today, and a file nobody can open carries the
verdict to UNKNOWN with its errno.

The human sentence read `no tracked source spells a stamp` over a `NOT_RUN` verdict, which asserts a
clean scan from a run that examined nothing. The status now leads, and a refusal prints its own reason
instead of a census it does not hold.

The exit code comes from `tools/verdict-exit.mjs`. The hand-rolled line gave a `NOT_RUN` the exit code
of a clean sweep. It is now 2, because this gate cannot decide over an empty declaration or an empty
measured set.
