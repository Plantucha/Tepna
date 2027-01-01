// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Input of the ECGDex scenes: three strap files of the repository maker.
import { repoMaker } from './shared.mjs';
export function make(put, work) {
  const file = repoMaker(work, 'make-synthetic-inputs.mjs');
  for (const n of ['h10', 'h10_gapped', 'flat_edr']) put('', `synthetic_ecgdex_${n}.txt`, file(`synthetic_ecgdex_${n}.txt`));
}
