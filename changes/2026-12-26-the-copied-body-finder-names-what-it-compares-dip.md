---
bump: patch
type: fixed
---

fix(tools): the copied-body finder and the probe coverage report say what they did not read

`find-copied-bodies` no longer counts the words of a comment, so a test copy without the comments gives a
hit. A body with another operator, number, text, regex, property or language name has its own heading and
is not called a copy. The report names the function forms that it does not read. When `biome` fails, the
tool ends with exit code 2 and the reason.

`probe-coverage` no longer calls the coverage complete while a survivor has no line. It asks for `--file`
when a sweep holds several files. It names arrow functions, and it does not call a survivor "top level"
when it cannot place it.
