// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// trio-fold-export.mjs — what the fold states about an export before it writes the file, and why a ring night has none.
//
// `trio-batch.mjs` runs its night loop at import, so a test can call nothing inside it. The rules
// live here for that reason, as `trio-fold-clock.mjs` does.
import { measuredSettle, oxyBins, uncutBeatBins } from './edge-settle-core.mjs';

/* THE SETTLE TIME FROM BEFORE THE CUT. A node cuts each edge at its floor before it computes, so the
   beats of the export start at the floor. Nothing in the file can then show a device that settles slower,
   and a floor that became too short stays unseen. The fold holds the whole record, so it measures there.
   OxyDex publishes its 1 Hz series uncut, so that leg reads the export itself.
   It ADDS one block to `recording.edgeSettle` and it changes nothing else. `analyzeUncut` runs once more
   over the whole record, and only where the node did cut it. */
export function stateUncutSettle(key, ex, analyzeUncut) {
  const es = ex && ex.recording && ex.recording.edgeSettle;
  if (!es || es.applied !== true) return null;
  const ts = ex.timeseries || {};
  let clean = null;
  if (key === 'oxy') clean = ts.spo2 && ts.spo2.values && ts.hr && ts.hr.values ? oxyBins(ts.spo2.values, ts.hr.values) : null;
  else clean = uncutBeatBins(key, analyzeUncut(), ex.recording.durSec);
  es.measured = measuredSettle(clean);
  return es.measured;
}

/* THE KEYS THE SCRUB DROPS ON PURPOSE, EACH WITH ITS REASON. `dexScrubExport` deletes every key that
   `export-schema.js` does not declare, and it names each one in `schema.scrubDropped`. Nobody read that
   list: #8135 added five keys, all 127 nights lost all five, and two consumers found no common window
   and said nothing. A dropped key that is not in this table is a defect until a person decides it. */
export const DELIBERATE_DROPS = {
  'recording.device': 'names the instrument, and the scrub keeps no device identity',
  'recording.deviceReason': 'explains a null in `recording.device`, which the scrub removes',
  'nights[].file': 'the name of the uploaded file, which can hold a device serial or a name',
  signalQuality: 'a table for the reader inside the app, about 14 kB a night of free text that nobody has read for identifiers',
  'nights[].signalQuality': 'the same table for the reader, one per night of the oximeter',
  'nights[].clockSeams': 'the detail of each seam; `clockSeamScan` keeps the verdict and the count',
  'recording.clockSeams': 'the detail of each seam; `clockSeamScan` keeps the verdict and the count'
};

/** The keys a scrub dropped that nobody decided to drop. */
export function unreviewedDrops(scrubbed) {
  const list = scrubbed && scrubbed.schema && scrubbed.schema.scrubDropped;
  if (!Array.isArray(list)) throw new Error('the export names no scrubDropped list, so no drop can be read from it');
  return list.filter((k) => !Object.prototype.hasOwnProperty.call(DELIBERATE_DROPS, k));
}

/* THE RING FILES OF ONE NIGHT AS ONE TEXT, in the order given, with the header kept one time. */
export function joinRingText(parts) {
  const head = parts[0].split('\n')[0];
  return (
    [parts[0].trimEnd()]
      .concat(
        parts
          .slice(1)
          .map((t) => {
            const lines = t.split('\n');
            return (lines[0].trim() === head.trim() ? lines.slice(1) : lines).join('\n').trimEnd();
          })
          .filter(Boolean)
      )
      .join('\n') + '\n'
  );
}

/* WHY OxyDex BUILT NO NIGHT from that text. `why` is the answer of `OxyDex.computeRefusal`. Its detail
   speaks of one file, and the fold hands it a join, so the count of the files goes beside it. Two files
   that overlap by more than a minute step the clock back at the join, and that reads as two sessions. */
export function ringRefusalText(why, nFiles) {
  const input = `the input was a join of ${nFiles} ring file(s)`;
  return why ? `no night (${why.reason}): ${why.detail}; ${input}` : `no night, and OxyDex names no reason; ${input}`;
}
