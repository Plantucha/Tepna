---
bump: patch
type: fixed
nodes: [Integrator]
---

The Integrator no longer calls HRV sources reliable when no moment lies in all of them. Three records in a chain
now give `incomparable` with the reason `no-shared-window`. The shared window uses the real instant when each
source declares its zone.

The confirmed apnea index counts only the desaturations inside the shared hours. The
surge count and the surge rate follow the same hours. A clock shift now also moves the posture, effort and
activity series of the summary. A shift from a fit alone leaves them and names them.

The sleep-stage block follows the same rule. It gives no REM gap when the records share no moment, or when they
share less than half of the shortest record. It then states the reason and keeps the REM share of each node.
