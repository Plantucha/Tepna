---
bump: patch
type: fixed
brief: none
---
`tools/xss-sink-gate.mjs` reads the whole value that an HTML sink gets.

- Before, it read one line, so a template that went on below that line passed as clean. A meal name could enter the GlucoDex page as markup that way (#9533).
- `outerHTML` and `insertAdjacentHTML` are sinks too.
- The gate does not judge a line that a PR adds inside an older sink. It prints the place of that sink.
- A base that git does not know, or a file that does not parse, gives exit 2 and the reason.
- The count of the whole tree goes from 190 to 222 in the ledger, because the gate sees more. No page changes.
- An inline handler of a page is read too, and an exemption covers the whole statement.
- An empty `--base`, or a run with no base, gives exit 2.
- `--json` gives its whole text to a slow reader. Before, a pipe could lose all after 64 kB.
