<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: minor
type: fixed
nodes: [PpgDex]
brief: none
---

An optical layout the parser read nothing from exported as the limb `wrist`, and no field told it from a measured wrist. `deriveSiteFromLayout` answered `'wrist'` for a record with no channels at all. All three export builders then wrote `site: r.site || 'wrist'` with `siteSource: 'device-default'`, which is what a real 3-LED Verity resolves to. So `siteSource` could not carry the one distinction it exists for, and a morphology tier justified by wrist literature rode on a site nobody established.

No layout now derives no site. One publisher, `ppgSiteFields`, answers for all three builders and for the identity block the page reads. A null site carries a null source and a new `siteReason` field. A reader can now tell a site nobody established from a field a builder forgot.

The identity block already called that record `siteState: 'failed'`, so the page and the export disagreed over one record. They now agree, field for field. Eight PpgDex fixtures gain the additive `siteReason` key, and no fixture changes a site it had read.
