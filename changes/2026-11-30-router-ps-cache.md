---
bump: patch
type: changed
---

Cache the router's `/api/ps` reads for 1.5 s.
`resident()` and `in_vram()` read `/api/ps` on both backends several times
per request. On 2026-11-30 that was about 1,980 reads an hour on each backend
for 680 embeds (board #10312). Each read also writes a log line on the backend.

One read per backend now serves every caller for `PS_TTL` s (env
`ROUTER_PS_TTL`, default 1.5). The router drops the cache after each unload it
sends and after each forward ends, so a load or unload that the router caused
is seen at once. A failed read is cached as "no read" for the same window, and
callers still treat it as nothing loaded, as before.

The installed copy in `~/bin` changes only when the owner deploys it.
