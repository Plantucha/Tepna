---
bump: patch
type: added
brief: none
---

**capture-host: the first page of the new workbench, at `/workbench`.** The Overview shows the state of the
box now and the record of the last night. It lists what needs attention first, then the health checks, the
last five nights, the coverage strip, the analyzers and the batteries. It uses the rules of the monitor and
adds no calculation. The other six menu entries open the present monitor, which stays as it is.

The page asks for a short state each 5 seconds, from the new address `/api/summary`. A page in a tab
that you do not see asks for nothing. When the box does not answer, the page says so and marks its figures as old.

One repair of the monitor comes with it. The chip for the clock rate of a sensor never appeared, because
the server did not send its three fields. The server now sends them.
