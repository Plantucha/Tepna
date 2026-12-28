---
bump: patch
type: fixed
nodes: [Integrator, OverDex]
brief: none
---
"Erase all data on this device" now deletes the Integrator history also when a page has that history open. Before, the Integrator page held its own database, so the erase stayed incomplete and the message named another tab. OverDex, the cohort runner and the sensor power study now let go of their databases too.
