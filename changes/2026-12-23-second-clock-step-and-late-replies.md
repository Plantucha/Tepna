---
bump: patch
type: fixed
brief: none
---
The loss audit no longer reads a second clock step in one session as a new start of the daemon. So a file boundary there does not move by one hour. A ring frame that is cut at the end of a session is in the count of lost bytes. The strap client refuses a query while an earlier reply on the link is not finished. After a lost clock read, the clock set uses a new link, and a lost read-back has its own note. A CPAP session that ends now does each of its end steps, also when one of them fails.
