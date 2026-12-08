---
bump: patch
type: fixed
brief: none
---

tools/analysis-rerun.mjs returned 0 for any number of failed tools. A run whose only tool captured nothing reported success. An --only value that named no page launched a browser, wrote an empty record and exited 0, and no line named the page it skipped. The exit code now comes from a tepna.verdict/1 object over the published record. Every published entry states that this run compared no paper value against it. The resume path re-runs a checkpoint entry that carries an error, because ck.done records the attempt and not the outcome.
