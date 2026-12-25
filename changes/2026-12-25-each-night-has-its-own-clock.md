---
bump: patch
type: fixed
---

**A wrong clock on one night no longer moves another night.** The Integrator fitted one shift for each device, on the last file of that device, and moved each of its records. With two nights, a correct night then moved by the delay of the other one, or a late night stayed. The order of the files decided which. Each record now has its own fit and its own shift.

The check that names a wrong clock now asks each record, and only against records that it can meet. Two records that lie more than 90 minutes apart share nothing to compare. Before, such a pair counted as agreement and hid a late night. `clockSkew.pairsNotExamined` now counts those pairs.

A record that gives no confident fit stays where it is, and `clockSkew.notApplied` lists it. A readback of one record no longer hides a late second record, unless the two share a partner that the readback shows to be late.

Each entry of `clockSkew.findings`, `applied` and `notApplied` now names its record in `rec`. With two records of one device, the page line names the date of the record. OverDex marks only the card of a moved night as clock-corrected.
