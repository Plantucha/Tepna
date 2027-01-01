// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The ten apps of the test. `scene` names the scenes in the order of the run: "back" loads exports of the scenes before it.
export const APPS = {
  ecgdex: { page: 'ECGDex' },
  oxydex: { page: 'OxyDex' },
  cpapdex: { page: 'CPAPDex' },
  glucodex: { page: 'GlucoDex' },
  // `zones`: two scenes run again in this time zone, and the result must be the same.
  hrvdex: { page: 'HRVDex', zones: { zone: 'Pacific/Auckland', scenes: ['one', 'absent'] } },
  pulsedex: { page: 'PulseDex' },
  ppgdex: { page: 'PpgDex' },
  motiondex: { page: 'MotionDex' },
  eegdex: { page: 'EEGDex' },
  integrator: { page: 'Integrator' }
};
export const NAMES = Object.keys(APPS);
