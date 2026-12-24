---
bump: patch
type: fixed
brief: none
---
A wrong `qc.digest_hour` or `qc.baseline_hour` in the capture config now sends one alert for each run of the daemon. The alert goes to the board topic, or to the page topic when the box has no board topic. It names each refused key. Before, the job stopped and only a log line said so.

An hour given as the text "-1" also turns its job off, and it now sends the alert. The number -1 turns the job off with no alert, as before.

The message for a wrong CPAP hour, window, switch or harvest limit now prints the value as the config states it. It cuts a value of more than 80 characters, and it says so.
