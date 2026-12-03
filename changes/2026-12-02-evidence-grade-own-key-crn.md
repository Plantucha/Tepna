---
bump: patch
type: fixed
brief: none
---
An evidence badge no longer accepts a grade outside the five published tiers. A grade called `toString` or `constructor` used to pass, and the badge label read "undefined". An array grade such as `["measured"]` used to read as `measured` and drew the highest tier. Now each of these draws the experimental disc. The registry report names the declared grade, and it shows an array as an array.
