---
bump: patch
type: fixed
brief: none
---

capture-host: a request on the monitor page no longer cuts a CPAP harvest or a recording that a person wears.

- The scheduled CPAP harvest and the manual pull now share one claim on the card. Each one turned the Wi-Fi of the card off at its end, so the first to finish cut the other.
- A manual pull during the scheduled harvest gets a 409 with the reason. A scheduled harvest during a manual pull waits, and its job file holds the reason.
- An error in the scheduled task no longer turns the Wi-Fi off under a manual pull.
- A manual pull now publishes `running`, so a deploy and a restart wait for it.
- The three requests that read the memory of a Polar pause its live capture. While the device is on a body, they now answer 409 with its name. `force: true` sends the request on, and the page asks first.
- `/api/polar/recordings` takes its address in a JSON body, as the other two requests do.
