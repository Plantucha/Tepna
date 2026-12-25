---
bump: minor
type: fixed
nodes: [MotionDex]
brief: none
---

MotionDex keeps the files of two nights apart, and the newest drop owns the page.

- **Two nights in one drop:** a stream that shares no time with the first stream gives no result, and the status line names it. Before, two files of 5 min from two days gave one session of 86,700 s. The rule also holds for a gap in one night.
- **A runs sidecar with no row inside its ACC file** is set aside with the reason `sidecar-outside-record`.
- **The export** has two new keys under `recording`: `setAside` (slot and reason) and `timeUnknown` (slot). Each one is present only when its list holds something.
- **A file with no time stamp** stays, and the line says that its time is unknown.
- **A slow read** no longer paints over a newer drop, and no night comes back after Clear all. A late night is still kept for the export.
- **An older drop** that ends late has its own words in the status line. An older copy of a night never replaces the newer copy.
- **Stored exports:** the page shows the first one that reads, and names each refused one. A sidecar alone no longer counts as a recording.
- **Export** stays on while the page holds a night, and the line says what it writes.
- **A failed read** gives a message, and a line says when a read runs.
- **The file input** takes the same file a second time.
