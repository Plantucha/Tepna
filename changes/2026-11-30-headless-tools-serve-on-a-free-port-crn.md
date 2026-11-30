---
bump: patch
type: fixed
---

Make two headless tools serve this checkout on a port the OS gives.
`tools/frozen-timeline-check.mjs` and `tools/resp-acc-headless.mjs` took
`http://127.0.0.1:8080` as their default origin. On the rig another service
holds that port and answers every bundle path with a 404. Measured on
origin/main 83cbd4932: `frozen-timeline-check.mjs` with no flag loaded nine
404 pages, printed "0 of 9" and exited 0. `resp-acc-headless.mjs` stopped
after a 30 s timeout at `#folderInput` (board #10418).

With no origin flag, each tool now starts an in-process server on port 0
(`tools/repo-origin.mjs`, moved out of `tools/browser-lane.mjs`). With an
origin flag, a page that is not a 2xx answer refuses the run with exit 2.
