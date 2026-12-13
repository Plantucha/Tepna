---
bump: minor
type: added
brief: RESIDUE.md
---

### ECGDex and PulseDex publish the Guzik and Porta asymmetry indices

- Both nodes compute two heart-rate asymmetry indices over the pNN50 pair population. Each pair is one Poincaré point.
- The Guzik index is the share of the squared distance to the line of identity from the points above it. The source is Guzik et al. 2006 (Biomed Tech, doi:10.1515/BMT.2006.054).
- The Porta index is the share of the off-line points below the line (Porta et al. 2008, Am J Physiol Regul Integr Comp Physiol, doi:10.1152/ajpregu.00129.2008).
- A point on the line has no direction, so it leaves both indices. Each node skips a pair across a removed member.
- With no off-line point, both values are null with a named reason. They never read the symmetric 50.
- The ECGDex summary export and the PulseDex node-export carry `guzikIndex` and `portaIndex` in the Poincaré block. The ECGDex HRV table shows both rows.
- Both registries grade the two indices emerging. The citation ledger holds the two new DOIs.
- The new test group holds 31 legs on synthetic records. Against the DSPs on main, 22 legs fail.
