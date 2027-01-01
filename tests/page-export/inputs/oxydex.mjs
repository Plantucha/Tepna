// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Input of the OxyDex scenes: five ring files of the repository maker.
import { repoMaker } from './shared.mjs';
export function make(put, work) {
  const file = repoMaker(work, 'make-synthetic-inputs.mjs');
  for (const n of ['', '_gap', '_longcycle', '_longnight', '_lossy']) put('', `synthetic_oxydex_o2ring${n}.csv`, file(`synthetic_oxydex_o2ring${n}.csv`));
}
