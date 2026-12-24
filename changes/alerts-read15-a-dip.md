---
bump: patch
type: fixed
---
A device `night_need_pct` that is not a number from 1 to 100 no longer stops the alert poller. The box uses the figure of the model and names the value in one warning. The box refuses a boolean.

The alert hint on the monitor shows the host and the port.

When the daily page cap holds a page that has an email, the email goes to each stored address through the email-only topic. It does not count as a page.

An `alerts.page_cap_per_day` that is not a whole number of 0 or more gives the default of 3 and one warning. The daemon did not start on such a value before.
