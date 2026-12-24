---
bump: patch
type: fixed
brief: none
---

A CPAP card read that fails now waits before the next try: 5 minutes, then 15 minutes, then 60 minutes. Before, the box read the card again on each minute, and with a webhook it sent a message on each try. The daily window and a new therapy end do not wait. The box sends one failure message for each job and day. The job row now keeps the reason of the failure, for the card and for the Wi-Fi. When the job record is unreadable at a start, the log no longer says that the job is in the queue again.
