---
bump: patch
type: fixed
brief: none
---

**The Wi-Fi uplink helper keeps its files in a folder of root, and it checks each byte of its input.**

- `tepna-wifi.sh` takes the network name in hex and the key on standard input. It refuses each other form.
- It writes its config new for each start and deletes it after the start. No Wi-Fi key stays there.
- The folder is `/var/lib/tepna-uplink`. Run `enable-clock-control.sh` one time to make it. Until then, a
  Wi-Fi scan or join from the monitor gives an error that names this script.
- A join now stops when the supplicant of the network before does not end.
- `tepna-btmon.sh` ignores its test variables when it runs as root.
- A join that gets no address from the network says it. The network key stays stored.
