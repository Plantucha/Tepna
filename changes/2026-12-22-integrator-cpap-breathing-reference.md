---
bump: minor
type: added
brief: INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md
---

The Integrator now reads the breathing rate of CPAPDex into its fusion, with the method `cpap-flow`. The PAP device measures the airflow, so its rate is the reference of the night. Each other source shows its difference from the reference in `vsReferenceBrpm`. Without a PAP rate, `reference` is null. A node on the bus that gives no rate appears in `absentSources` with the reason from its export. The consensus stays the median of the sources.
