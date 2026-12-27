---
bump: patch
type: added
nodes: [capture-host]
brief: none
---

A background job computes the rows of the Nights list before you open the page. It looks each 10 minutes for a closed night whose files changed, and it keeps the row of that night in `run/`. An open night gets no row.

The job runs at the lowest priority and can write in `run/` alone. While a device records, it computes one night at a time. It does nothing until a person enables its timer with `systemctl enable --now tepna-nights.timer`.

The web server and the job now keep the entries of each other in the shared cache of stream figures.
