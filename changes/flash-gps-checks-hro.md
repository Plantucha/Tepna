---
bump: patch
type: fixed
brief: none
---
Three `capture-host` setup scripts now check first and report a failed step. The old dongle flasher names the current brief first, and a flash needs `--old-image`. It writes to the one Nordic bootloader and fails when no new radio comes back.

The GPS time installer checks its files and the subnet before the first change. It counts each failed step and ends with an error. The CPAP Wi-Fi installer refuses a port that is not a Wi-Fi port. Each unknown option stops the first two scripts.
