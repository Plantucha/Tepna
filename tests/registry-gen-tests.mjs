// Tepna — tests/registry-gen-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* `codegen/dex-registry-gen.js` refuses a metric with no `tier` or no `cite` (registry F1, Kestrel
   thread 7). Before, an absent tier became depth 'advanced' and an absent cite became the metric's
   own name, so an entry shipped a grade with no source. Each plant removes ONE field from a valid
   metric, so a refusal can only come from that field. */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const gen = require('../codegen/dex-registry-gen.js');

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};

const base = () => ({ id: 'm1', name: 'Metric one', abbr: 'M1', unit: 'bpm', tier: 'core', evidence: 'validated', cite: 'Task Force 1996' });
const mk = (patch) => ({ node: 'EEGDex', sections: [{ id: 's', metrics: [Object.assign(base(), patch)] }] });
const refuses = (manifest) => {
  try {
    gen.generateRegistry(manifest);
    return null;
  } catch (e) {
    return String(e.message);
  }
};
const entry = Object.keys(gen);
ok(entry.length > 0, 'the generator exports an API: ' + entry.join(','));

ok(refuses(mk({})) === null, 'CONTROL · a manifest with tier, cite and evidence is accepted');
const noTier = refuses(mk({ tier: undefined }));
ok(noTier !== null && /tier/.test(noTier), 'an absent tier is refused and the message names tier: ' + noTier);
const badTier = refuses(mk({ tier: 'extra' }));
ok(badTier !== null && /tier/.test(badTier), 'an unknown tier is refused: ' + badTier);
const noCite = refuses(mk({ cite: undefined }));
ok(noCite !== null && /cite/.test(noCite), 'an absent cite is refused and the message names cite: ' + noCite);
const blankCite = refuses(mk({ cite: '   ' }));
ok(blankCite !== null && /cite/.test(blankCite), 'a blank cite is refused: ' + blankCite);
const named = refuses(mk({ cite: undefined, fullName: 'Has a full name' }));
ok(named !== null, 'a fullName does not stand in for an absent cite');

const eeg = JSON.parse(readFileSync(new URL('../codegen/manifests/eegdex.manifest.json', import.meta.url), 'utf8'));
ok(refuses(eeg) === null, 'the committed EEGDex manifest still generates');

if (fails.length) {
  console.error('registry-gen-tests FAIL\n  ' + fails.join('\n  '));
  process.exit(1);
}
console.log('registry-gen-tests ✓ ' + pass + ' assertions');
