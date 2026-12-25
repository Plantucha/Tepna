---
bump: patch
type: fixed
brief: none
---

The morning report, the sniffer script, the RSSI helper and two sensor probes now show a failure as a failure.

- The morning report still sends its line when it cannot write its file. The line says that there is no file, and the exit code is 6.
- A config file that the morning report cannot use stops it before the report. Before, it used the default folder and turned the alerts off, with exit code 0.
- A sniffer that ignores the stop signal at the end of its window counts as a full window.
- The RSSI helper reads the status byte of the controller. A failed read no longer gives 0 dBm.
- The Verity survey stops each recording also after an interrupt.
- The survey exits with 1 when the sensor did not confirm the stop. It exits with 2 when it could not look.
- The clock experiment restores the clock of the sensor also after an interrupt during the write. A failed restore gives exit code 1.
- Only a refusal code from the sensor reads as a refusal to set the clock. Each other error gives no answer about the clock.
- Both probes print the report before they write the file, so a bad path does not lose it.
