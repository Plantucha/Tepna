---
bump: patch
type: fixed
brief: none
---
A wrong `qc.digest_hour` or `qc.baseline_hour` in the capture config now sends one alert for each run of the daemon. The alert goes to the board topic, or to the page topic when the box has no board topic. The alert names each refused key. Before, the job stopped and only a log line said so. The message for a `cpap.at_hour` outside 0 to 23 now prints the value as the config states it. A config value in such a message is cut at 80 characters, and the message says so. The messages for `cpap.spool_pull.at_hour` and `cpap.spool_pull.window_h` print the value in the same form. The messages for the spool switch and for the three harvest limits cut a long value too. An hour given as the text "-1" also turns its job off, and it now sends the alert. The number -1 turns the job off with no alert, as before.
