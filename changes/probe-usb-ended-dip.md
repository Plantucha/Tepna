---
bump: patch
type: fixed
---

capture-host: the USB probe of the Polar dock marks a reply that did not end.

- `fetch` returns `ended`. `complete` is true only when the END flag came and the parse found no cut.
- A payload that the parser refuses gives `truncated: null` and `entries: null`. A payload with no entry gives `entries: []`.
- A failed read or write returns the error with the bytes that came before it.
- `main` exits 2 when the fetch got no answer. Exit 1 stays for an absent device.
