/*
 * export-schema.js — Tepna shared export ALLOW-LIST (CORE, DOM-free)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * THE ONE PLACE THAT SAYS WHAT SURVIVES A SCRUB (EXPORT-SCRUB-ALLOWLIST §3,
 * owner ruling 2026-10-12: the allow-list lives in one shared schema file, and
 * every node export plus the Integrator reads it).
 *
 * WHY A FILE OF ITS OWN, and not another array inside `dex-export.js`:
 *   · `dex-export.js` is the MECHANISM. This is the DECLARATION. A node author
 *     adding a field needs to read the declaration, and asking them to read a
 *     scrub implementation to find it is how the deny-list stayed fail-open.
 *   · Ten bundles carry it — the eight apps that export, the Integrator and
 *     OverDex — so one edit changes every node's scrub at once, the property a
 *     per-node copy could never have.
 *
 * FAIL-CLOSED, which is the whole point. The scrub this declares BUILDS its
 * output from these key sets, so a key nobody declared is ABSENT from a
 * scrubbed export. The deny-list it replaces did the opposite: every fix in
 * `dex-export.js`'s history ADDED a key, and the next identifier a node author
 * invented leaked until somebody noticed (SELF-INGEST-FOLLOWUPS-II §F1 widened
 * the element loop after a leak; #3344 found per-element `inputs[].sha256`
 * surviving; the 07-xx pass missed the per-element `provenance` copy and a real
 * export named `Jane_Smith_O2Ring S 2100_20260612230016.csv` went through a
 * scrub marked ON).
 *
 * AND A DROP IS NEVER SILENT (CLAUDE.md §∅ — an output over absent input
 * reports the absence). The scrub names every key it removed in
 * `schema.scrubDropped`, as dotted block paths, so a node author who adds a
 * field sees it named in the scrubbed export instead of discovering months
 * later that fusion never received it. Fail-closed and visible, never
 * fail-closed and quiet.
 *
 * HOW THE KEY SETS WERE DERIVED — measured, not imagined. Every
 * `ganglior.node-export` envelope in this checkout's committed corpus was read
 * and its keys counted per block (2026-10-12: 100 export files, 50 envelopes,
 * 37 distinct envelope keys, 51 recording keys, 51 element keys). The sets
 * below are those measured keys MINUS the identifier routes the contract names:
 * `recording.{device,serial,model,source}`, the element filename keys and every
 * `provenance.inputs[]` field but the byte count. Nothing was added on a hunch:
 * a key that no export carries is not declared, because declaring it would be a
 * guess dressed as a contract.
 *
 * ⚠ ONE KEY CARRIES A DECLARED VALUE GUARD, and §3 asked for none. `source` is
 * overloaded across the fleet: ECGDex and GlucoDex write a semantic tag there
 * ('file', 'welltory') and PpgDex writes the raw upload filename. §3 proposed
 * retiring the filename-shape regex and letting the declaration decide, but a
 * committed contract assertion decides first — `tests/dex-tests.js` pins
 * `recordings[].recording.source` surviving as 'file', with the reason in its
 * own name: the scrub removes identity, not meaning. 44 of 48 measured
 * envelopes carry `recording.source`, so an undeclared `source` would strip a
 * tag off nearly every export. So the key stays declared and the shape test
 * moves from the scrub's code into GUARDS below, where a reader looking for the
 * rule finds it beside the declaration. The regex did not go away; it stopped
 * being a secret. A node that wants a tag no guard can mistake for a path
 * writes it under a key that means a tag and nothing else, and that key is a
 * one-line addition here.
 *
 * ⚠ WHERE THE ALLOW-LIST STOPS, AND THE ONE RULE BELOW IT (ES-1 F3, Tern batch 89).
 * The allow-list decides keys at the BLOCK level: `schema`, `recording`, `provenance`
 * and the per-element twins, which BLOCK_CHILDREN wires. Every other declared key is
 * a LEAF, and a leaf passes by value, so a metric bag (`stats`, `measurement`,
 * `ganglior_events[].meta`) is not walked key by key. One rule reaches inside it:
 * IDENTITY_KEYS below (`device`, `serial`, `inputRef`, `sha256`) leave a leaf at any
 * depth, and `scrubDropped` names each one by its dotted path. Measured on
 * 2026-12-03: 0 of 605 committed envelopes carry one of the four inside a declared
 * leaf, so the rule moves no committed value. It exists so that a serial a node
 * writes into a bag next month does not reach a shared file with an empty report.
 *
 * WHICH `schema` KEYS MUST BE PRESENT (ES-1 F2). Fourteen keys are declared
 * in `ALLOW.schema`, and a declared key is a key that may SURVIVE, not one that must
 * EXIST. SCHEMA_PRESENCE below states what `CrossNightEnvelope.validateNodeExport`
 * checks: `name` and `node` are required (an absent one is an error), an absent
 * `version` is a warning, and every other declared key is optional. A test holds the
 * validator to this declaration key by key, so the two cannot drift.
 *
 * DOM-free; sync; loadable in node:vm. Declares data and one pure projection
 * helper, and reads nothing from its environment.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';

  /* The arrays a multi-record envelope carries its per-element blocks in. EVERY known carrier:
     nights[] (OxyDex/CPAPDex), recordings[] (ECGDex/PulseDex), sessions[] (PpgDex). A new carrier
     is a new entry HERE, and until it is one its elements are dropped whole rather than passed
     through unscrubbed — the fail-closed direction, and `scrubDropped` names the array. */
  var ELEMENT_ARRAYS = ['nights', 'recordings', 'sessions'];

  /* ── THE ALLOW-LIST ───────────────────────────────────────────────────────────────────────────
     One entry per BLOCK, each a flat list of surviving keys. A key whose value is itself a
     declared block is listed here AND wired in BLOCK_CHILDREN below, so the projection recurses
     instead of copying an identifier-bearing sub-object wholesale. */
  var ALLOW = {
    /* The envelope's own keys. Node metric bags (`hrv`, `apnea`, `oximetry`, …) are listed by
       name: a node adding a tenth bag adds it here, which is the reviewable decision §3 asks for. */
    envelope: [
      'schema',
      /* ES-1 F4 (Tern batch 89). `validateNodeExport` accepts a top-level `node` when
         `schema.node` is absent, and it prefers a top-level `bus`. `cohort-worker.js` writes that
         shape and `cpapdex-coimport.js` reads `json.node`. Undeclared, the scrub dropped both,
         so a valid export left the app as one the validator rejects. Both are node and bus
         NAMES, never a device. */
      'node',
      'bus',
      'recording',
      'kernel',
      'measurement',
      /* Why the node published no `measurement` (§∅): an authored text of `ppgdex-dsp.js` with two
         counts in it. The refold of 2026-12-19 dropped it on 11 ring exports. */
      'measurementReason',
      'measurements',
      'reserved',
      'quality',
      'timeseries',
      'hrv',
      'hrvStability',
      'personalization',
      'apnea',
      'morphology',
      'cardiorespiratory',
      'sleep',
      'validation',
      'motion',
      'acc',
      'oximetry',
      'glycemic',
      'glucose',
      'variability',
      'patterns',
      'nutrition',
      'fusion',
      'metrics',
      'crossMetrics',
      'crossNode',
      'crossNight',
      'summary',
      'generated',
      'fmtVersion',
      'ganglior_events',
      'recordingCount',
      'nightCount',
      'nights',
      'recordings',
      'sessions'
    ],
    /* `scrubbed` and `scrubDropped` are the scrub's own marks, declared so the projection that
       writes them does not have to make an exception for itself. */
    /* `multiSession` (ES-1 F1, Tern batch 89) is the PpgDex carrier flag beside `multiNight` and
       `multiRecording`. The Integrator unwraps `sessions[]` only when the flag stands, so a scrub
       that dropped it turned a two-session export into one record with no events. */
    schema: ['name', 'version', 'node', 'nodeVersion', 'generated', 'doc', 'units', 'bus', 'multiNight', 'multiRecording', 'multiSession', 'provenance', 'scrubbed', 'scrubDropped'],
    /* COARSE build stamp kept (integrity, not identity); `inputs[]` recursed to the byte count. */
    provenance: ['buildHash', 'generated', 'scrubbed', 'inputs'],
    /* The byte count is non-identifying integrity. `name`, `sha256` and `lastModifiedMs` are the
       three routes #3344 and the F13 pass found, and none of them is declared. */
    provenanceInput: ['bytes'],
    /* No `device`, no `serial`, no `model`, no `source` — see the file header on `source`.
       `contentId` IS declared: EXPORT-IDENTITY's handle is identity-FREE and deterministic. */
    recording: [
      'source',
      'startEpochMs',
      'endEpochMs',
      'offsetMin',
      'contentId',
      'durationSec',
      'durationMin',
      'durSec',
      'spanMin',
      'spanDays',
      'recordedMin',
      'durationBasis',
      'durationDaysActive',
      'activeMin',
      'sampleRateHz',
      'tier',
      'tierNote',
      'beats',
      'epochs5min',
      'epochsRefused',
      'longRecording',
      'events',
      'mode',
      'modeLabel',
      'modeWhy',
      'ambulatory',
      'activityScore',
      'coverage',
      'coveragePct',
      'channel',
      'site',
      'siteSource',
      /* A null `site` with no reason reads as a lost value (§∅). The text is an authored constant. */
      'siteReason',
      'timingSource',
      'hostAxis',
      /* THE SHARED TIMING BLOCK, THE VALIDITY BLOCK AND THE SEAM SUMMARY (declared 2026-11-09).
         Measured over the 28 envelope-shaped node-exports in the corpus: the scrub dropped
         `recording.timing` from 28 of 28, `recording.validity` from 20 of 28 and
         `recording.clockSeamScan` from 3 of 3 PulseDex exports. So a shared export carried the
         clinical summary and no timebase provenance at all, and §∅ names that loss a defect: a
         consumer could not tell one clock from nobody looked. Every key in all three blocks is a
         count, a rate, an enum or an authored sentence — the twelve `timing` keys are
         `timingSource`/`independent`/`anchors`/`spanMs`/`ppm`/`spanPpm`/`resyncs`/`seams`/`rate`/
         `rateRaw`/`rateApplied`/`reason`, and `validity` adds seam counts plus `upstreamNodes`,
         which names nodes, never devices. The per-seam DETAIL lists (`clockSeams`,
         `clockSeamRefusals`) stay undeclared: the summary carries the counts, and the detail is
         unmeasured against the corpus, so it is named in `scrubDropped` rather than waved through. */
      'timing',
      'validity',
      'clockSeamScan',
      /* THE PER-SEGMENT OFFSET DETAIL (declared 2026-11-12 for row
         `2026-11-12-the-allow-list-drops-the-ppg-offset-segmentation`). This is the one per-seam
         DETAIL list the 2026-11-09 comment above holds back, and it is declared now because the
         measurement that comment waited for exists. Two folds at `2caee6fcd` wrote 16 node-exports
         over 8 nights, and 15 of the 16 name `recording.offsetSegments` in `scrubDropped`; the 16th
         is the control, a ring rail at one segment that takes the whole-file path and publishes no
         array (`VERITY-SEAM-REFOLD-FOLLOWUPS-2026-10-28-BRIEF.md` §5.1). #4070 published the field
         so a reader could tell a night corrected per segment from a night corrected by one rate, and
         the scrub deleted that answer from every scrubbed export.
         EVERY ONE OF THE TEN EXPORTED KEYS MEETS THE CRITERION THAT COMMENT STATES — a count, a
         rate, an enum or an authored sentence: `fromDevMs`/`toDevMs` are DEVICE-counter positions and
         carry no wall clock, `anchors`/`spanS` are counts, `flatOffsetMs`/`residualRmsMs`/`jitterMs`/
         `ppm` are measurements, `rate` is an enum, and `rateReason` is built in
         `ppgdex-dsp.js` from numbers and named constants alone, so it holds no path and no serial.
         `clockSeams` and `clockSeamRefusals` stay undeclared: this declaration rests on a corpus
         measurement of THIS field, and neither of those has one. */
      'offsetSegments',
      'deviceEpoch',
      'unit',
      'sourceUnit',
      'cadenceMin',
      'readings',
      'clamp',
      'cpapInUse',
      'dateAnchorMs',
      'therapyHours',
      'sessionCount',
      'sessions',
      'offMaskGaps',
      'measurements',
      'windows',
      'firstTMs',
      'lastTMs',
      /* WHAT THE READER COULD NOT USE (`rowsDropped`, declared 2026-11-26 for row
         `2026-11-25-three-parsers-drop-rows-without-a-count`). The same GATE C leg that named
         `clockSeamScan` above names this one: the OxyDex app export is scrubbed by default, so the
         count reached the export and the scrub deleted it again. Measured over the committed
         exports that carry the field — 14 carry it, 10 are envelope-shaped, and the scrub dropped
         it from 9 of those 10. Seven lost `recording.rowsDropped` (4 GlucoDex, 3 HRVDex) and two
         lost the night key (the OxyDex synthetic goldens); the other 4 are array-shaped stored
         summaries that `scrubExport` refuses outright. EVERY LEAF IS A COUNT of rows the parser
         removed: `total` plus one counter per reason. So the block holds no path, no serial and no
         wall clock, and it meets the criterion the 2026-11-09 comment states. A scrub that strips
         it publishes "nothing dropped" over a file that lost rows, and §∅ names that a defect. */
      'rowsDropped',
      /* THE COMPUTED SPAN (declared 2026-12-19). ECGDex, PpgDex and OxyDex leave out the minutes in
         which a sensor settles (#8135), and these five keys are the only place that says so. Measured
         over the 127 nights of the refold of 2026-12-19: `tools/trio-batch.mjs` writes through this
         scrub, and all 127 nights lost all five keys on all three nodes. The Integrator and
         `tools/tch-multinight.mjs` then found no common window and said nothing.
         Two of the keys are wall-clock instants of the class of `startEpochMs`, which is declared, and
         the grid start is a third. `epochGridSource` is an enum. `edgeSettle` holds a flag, an authored
         reason, two floors in seconds and the sensor MODEL, never a serial. */
      'computeStartMs',
      'computeEndMs',
      'edgeSettle',
      'epochGridStartMs',
      'epochGridSource',
      /* THE DEVICE-COUNTER RE-ANCHORS (declared 2026-12-19). The same refold dropped the key on 13 ECGDex
         and 11 ring exports. Every leaf is a number: a sample index, a step, a delta and an offset in ms.
         A reader who loses it takes two fused device epochs for one. */
      'clockResyncs',
      /* THE COUNTS AND THE REASONS THE BUILDERS WRITE (declared 2026-12-25; ES-B, Tern #26425). Each
         key below left every scrubbed export with its value, so a reader of a shared file saw a
         null span or an absent HRV with no reason, and a cleaned record with no count of the
         cleaning. Each one carries a guard in GUARDS: a count is a finite number, a flag is a
         boolean, a reason is an authored token or an authored sentence. A value of another shape
         is dropped and named, so no structure passes under a count's name. */
      'spanReason',
      'hrvReason',
      'durSecReason',
      'deviceReason',
      'activityScoreReason',
      't0Source',
      'coverageBasis',
      'sampleRateSource',
      'artifactPct',
      'nArtifact',
      'nReplaced',
      'replacedPct',
      'repairedSec',
      'repairedMaxSec',
      'correctedSec',
      'nBlocked',
      'nCellUnread',
      'nAbsent',
      'nZero',
      'untimedBeats',
      'nAbsentIn',
      'nNonPositiveIn',
      'rowsRepeated',
      'blockerColumnAbsent',
      'rtcOffsetS',
      'rtcVerifiedAtMs',
      'rtcResetSuspect'
    ],
    /* A per-element block is a small envelope: its own schema/recording/provenance recurse, and
       its metric bags are listed by name. `file` is NOT here — `nights[].file` carried the upload
       name verbatim and is the route the F13 measurement caught. */
    element: [
      'source',
      'schema',
      'recording',
      'provenance',
      'kernel',
      'reserved',
      'date',
      't0Ms',
      'contentId',
      'quality',
      'ganglior_events',
      'hrv',
      'metrics',
      'crossMetrics',
      'oximetry',
      'crossNode',
      'fmtVersion',
      'personalization',
      'apnea',
      'hrvStability',
      'cardiorespiratory',
      'morphology',
      'sleep',
      'acc',
      'timeseries',
      'stats',
      'summary',
      'odi4',
      'odi3',
      'hypoxicBurden',
      'motionProfile',
      'sleepQuality',
      'desatProfile',
      'hrProfile',
      'crossSignal',
      'spo2Advanced',
      'hrAdvanced',
      'composite',
      'sbii',
      'pred3p',
      'desSev',
      'ctPrecise',
      'sleepStability',
      'artifact',
      'hr_spikes',
      'oscillations',
      'flags',
      'newMetrics',
      'research',
      'ecgFusion',
      /* `hrvScore` carries no corpus count: no committed export has one, and `tests/dex-tests.js`
         plants it as the clinical content a scrub must not touch. It is declared on the strength of
         that committed assertion, and the distinction is worth keeping visible — every key above it
         was read off a real export, this one was read off a test. */
      'ansAge',
      'hrvScore',
      /* `clockSeamScan` and `measurement` (declared 2026-11-09, the GATE C red on #4724). The
         app-export-against-compute leg in `Dex-Test-Suite.html` reds the moment a night element
         loses a physiological field, and it named these two: the scrub stripped OxyDex's whole
         headline measurement block and its seam verdict. `measurement` holds one block per metric
         id, each `value` + `window` + `code` + `basis` + `quality` + `uncertainty` + `evidence`.
         Two of its leaves were read before declaring it. `evidence.envelopeRef` is the capture
         `session_id`, which `capture-host/capture.py:5843` states is the 14-digit START STAMP —
         the same instant `recording.startEpochMs` already declares. `sourceChannel` is a per-node
         CONSTANT ('O2Ring:spo2'), so it names a device family that `schema.node` already names and
         carries no hardware revision; it is not the `model` the header above refuses, which is a
         revision-bearing device string. `evidence.inputHash` is `contentId`, declared
         identity-free three blocks up. */
      'clockSeamScan',
      'measurement',
      /* The twin of the envelope's key (ES-A, 2026-12-25). An element with a null `measurement`
         lost its reason in the scrub, and the envelope of one night kept it. */
      'measurementReason',
      /* `rowsDropped` on the night element, declared with the `recording` twin above and on the
         same measurement. OxyDex publishes the count per night, HRVDex and GlucoDex publish it per
         recording, so one key needs declaring in both sets. */
      'rowsDropped',
      /* `coverage` on the per-element block, the twin of the `recording.coverage` key declared
         above and the same content per night: `{ kind, spanSec, segments[], recordedSec, n,
         source }`, which `dex-export.js coverageFromSegments` builds. Measured 2026-12-06 on a
         two-segment OxyDex night — the scrub reported `scrubDropped: ["nights[].coverage"]`, so a
         multi-night export left the app with no coverage on any night, and a ring dropout counted
         as recorded time in the consumer. The envelope twin survived the same scrub, which is why
         a single-night export kept its claim and every multi-night one lost it. It names no
         device: `segments[].startMs` is the floating wall-clock instant that the declared `t0Ms`
         and `recording.startEpochMs` already state. */
      'coverage',
      /* The epochs a clock seam refused, per night: `{ series, tMin, reason, seams }`, two counts and two
         enums. Without it a refused epoch reads as one the ring never recorded (§∅). Measured on the refold
         of 2026-12-19: 1 of 127 nights carries it, and the scrub dropped it there. */
      'clockSeamRefusals'
    ],
    elementSchema: ['name', 'version', 'node', 'nodeVersion', 'generated', 'doc', 'units', 'provenance', 'scrubbed', 'scrubDropped'],
    elementRecording: [
      'source',
      'startEpochMs',
      'offsetMin',
      'contentId',
      'durSec',
      'durationSec',
      'durationMin',
      'dateAnchorMs',
      'sampleRateHz',
      'tier',
      'tierNote',
      'mode',
      'modeLabel',
      'modeWhy',
      'ambulatory',
      'activityScore',
      'beats',
      'epochs5min',
      'longRecording',
      'therapyHours',
      'sessionCount',
      'sessions',
      'offMaskGaps',
      /* The same three as `recording` above, for the same measured reason — a per-element recording
         block is the same content per night. */
      'timing',
      'validity',
      'clockSeamScan',
      /* …and the computed span with its re-anchors, the twins of the `recording` keys declared 2026-12-19. */
      'computeStartMs',
      'computeEndMs',
      'edgeSettle',
      'epochGridStartMs',
      'epochGridSource',
      'clockResyncs',
      /* The same counts and reasons as `recording` above (ES-B, 2026-12-25), under the same guards.
         A two-record PulseDex summary lost each of them inside `recordings[].recording`. */
      'spanReason',
      'hrvReason',
      'durSecReason',
      'deviceReason',
      'activityScoreReason',
      't0Source',
      'coverageBasis',
      'sampleRateSource',
      'artifactPct',
      'nArtifact',
      'nReplaced',
      'replacedPct',
      'repairedSec',
      'repairedMaxSec',
      'correctedSec',
      'nBlocked',
      'nCellUnread',
      'nAbsent',
      'nZero',
      'untimedBeats',
      'nAbsentIn',
      'nNonPositiveIn',
      'rowsRepeated',
      'blockerColumnAbsent',
      'rtcOffsetS',
      'rtcVerifiedAtMs',
      'rtcResetSuspect',
      /* ES-C (Tern #26554, 2026-12-25). One record and two records must give the same block. Each of
         the five is declared for the envelope, and a two-record PulseDex summary lost them in each
         element. The guards for them stand on the element only. */
      'coveragePct',
      'recordedMin',
      'spanMin',
      'windows',
      'durationBasis'
    ]
  };

  /* Which declared key leads into which block. The projection reads ONLY this map, so a block
     reachable by two routes (an element's `schema.provenance` and the envelope's) is projected by
     the same declaration both times — the drift that let the per-element twin leak. */
  var BLOCK_CHILDREN = {
    envelope: { schema: 'schema', recording: 'recording' },
    schema: { provenance: 'provenance' },
    elementSchema: { provenance: 'provenance' },
    element: { schema: 'elementSchema', recording: 'elementRecording', provenance: 'provenance' },
    provenance: {},
    provenanceInput: {},
    recording: {},
    elementRecording: {}
  };

  /* Which declared key holds an ARRAY of blocks rather than one. */
  var BLOCK_CHILD_ARRAYS = {
    envelope: { nights: 'element', recordings: 'element', sessions: 'element' },
    provenance: { inputs: 'provenanceInput' }
  };

  /* A path separator, or a dotted extension of one to five characters at the end. A semantic tag has
     neither — 'file', 'welltory', 'ResMed AirSense 11 (EDF set)', 'firmware 2.1 build' all pass, and
     'PLANT_PATH/x.csv', 'a\\b.edf' and 'Jane_Smith_O2Ring S 2100_20260612230016.csv' all fail. */
  var _FILE_SHAPE_RE = /[\\/]|\.[A-Za-z0-9]{1,5}$/;
  function _tagNotPath(v) {
    return typeof v !== 'string' || !_FILE_SHAPE_RE.test(v);
  }

  /* block → key → predicate. A DECLARED key whose VALUE fails its guard is dropped and named, so a
     guard reads in the report exactly like an undeclared key: one list of what did not survive. */
  /* ES-B — the value shapes of the counts and the reasons declared on 2026-12-25. `null` passes each
     one, because an absent count is null and never 0 (§∅). An authored TOKEN is lower-case words
     joined by hyphens ('clock-seam', 'ns-counter'). An authored SENTENCE holds no path separator
     and no file extension at its end, the same test `source` takes. */
  function _numOrNull(v) {
    return v === null || (typeof v === 'number' && isFinite(v));
  }
  function _boolOrNull(v) {
    return v === null || typeof v === 'boolean';
  }
  var _TOKEN_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  function _tokenOrNull(v) {
    return v === null || (typeof v === 'string' && v.length <= 64 && _TOKEN_RE.test(v));
  }
  function _sentenceOrNull(v) {
    return v === null || (typeof v === 'string' && v.length <= 400 && !_FILE_SHAPE_RE.test(v));
  }
  var _REC_GUARDS = { source: _tagNotPath };
  (function () {
    var by = [
      [
        _numOrNull,
        [
          'artifactPct',
          'nArtifact',
          'nReplaced',
          'replacedPct',
          'repairedSec',
          'repairedMaxSec',
          'correctedSec',
          'nBlocked',
          'nCellUnread',
          'nAbsent',
          'nZero',
          'untimedBeats',
          'nAbsentIn',
          'nNonPositiveIn',
          'rowsRepeated',
          'rtcOffsetS',
          'rtcVerifiedAtMs'
        ]
      ],
      [_boolOrNull, ['blockerColumnAbsent', 'rtcResetSuspect']],
      [_tokenOrNull, ['spanReason', 'hrvReason', 'durSecReason', 't0Source', 'coverageBasis', 'sampleRateSource']],
      [_sentenceOrNull, ['deviceReason', 'activityScoreReason']]
    ];
    for (var a = 0; a < by.length; a++) for (var b = 0; b < by[a][1].length; b++) _REC_GUARDS[by[a][1][b]] = by[a][0];
  })();

  /* THE `recording` KEYS THAT DO NOT SURVIVE, AND WHY (ES-B). A gate in the suite runs each node's
     export builder on made-up input and holds every dropped `recording` key to these two lists,
     so a key that a builder adds tomorrow reds there and does not leave in silence.
     - `intended`: the key names the instrument or the file. It must not survive.
     - `open`: the value is a structure and nobody read its leaves for identity. It stays
       dropped and named until a reader declares it with its own block. `clockSeams` stands here
       for its structured forms only (PulseDex writes an object, GlucoDex an array).
     - `elementOpen`: a key declared in `recording` and NOT in `elementRecording`. It survives in
       the export of one record and leaves the element of a multi-record one. ES-C emptied the
       list on 2026-12-25, and the gate holds it empty. */
  var RECORDING_DROPS = {
    intended: ['device', 'fname'],
    open: [
      'clockSeams',
      'clockGaps',
      'clockSeamWindows',
      'warmupWindow',
      'warmupSuspect',
      'duplicateStamps',
      'outOfRange',
      'warmedOver',
      'columnsAbsent',
      'counterLoss',
      'flatRuns',
      'longBeats',
      'clockAlignment'
    ],
    elementOpen: []
  };

  /* ES-C — the element has its own object, because the five keys below take a guard on the element
     only. The envelope has no guard on them: nobody read each envelope writer of `windows`. */
  var _ELEM_REC_GUARDS = {};
  (function () {
    for (var k in _REC_GUARDS) if (Object.prototype.hasOwnProperty.call(_REC_GUARDS, k)) _ELEM_REC_GUARDS[k] = _REC_GUARDS[k];
    var nums = ['coveragePct', 'recordedMin', 'spanMin', 'windows'];
    for (var n = 0; n < nums.length; n++) _ELEM_REC_GUARDS[nums[n]] = _numOrNull;
    _ELEM_REC_GUARDS.durationBasis = _tokenOrNull;
  })();

  var GUARDS = {
    recording: _REC_GUARDS,
    elementRecording: _ELEM_REC_GUARDS,
    element: { source: _tagNotPath }
  };

  /* ES-1 F2 — what `validateNodeExport` (crossnight-envelope.js) needs in `schema`. `required`
     keys error when absent (`node` may stand at the top level instead, see `envelope` above),
     `warnIfAbsent` keys warn, and every other key in ALLOW.schema is optional. Rejected: one
     required list for all declared keys, because 595 of 604 committed exports carry no `units`
     and each of them would then fail. */
  var SCHEMA_PRESENCE = { required: ['name', 'node'], warnIfAbsent: ['version'] };

  /* ES-1 F3 — the keys that leave a declared LEAF at any depth (see the file header). */
  var IDENTITY_KEYS = ['device', 'serial', 'inputRef', 'sha256'];
  var _identitySet = {};
  for (var _ik = 0; _ik < IDENTITY_KEYS.length; _ik++) _identitySet[IDENTITY_KEYS[_ik]] = true;

  function _shallow(o) {
    var c = {};
    var ks = Object.keys(o);
    for (var i = 0; i < ks.length; i++) c[ks[i]] = o[ks[i]];
    return c;
  }

  /* Copy-on-write: a leaf with no identity key comes back as the SAME value, so the common case
     allocates nothing. A leaf with one comes back as a fresh copy along the path to it, and the
     input is never written. */
  function _stripIdentity(v, path, dropped) {
    if (!v || typeof v !== 'object') return v;
    var out = v;
    var i;
    if (Array.isArray(v)) {
      var ap = path + '[]';
      for (i = 0; i < v.length; i++) {
        var x = _stripIdentity(v[i], ap, dropped);
        if (x !== v[i]) {
          if (out === v) out = v.slice();
          out[i] = x;
        }
      }
      return out;
    }
    var keys = Object.keys(v);
    for (i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (_identitySet[k] === true) {
        if (dropped) dropped.push(path + '.' + k);
        if (out === v) out = _shallow(v);
        delete out[k];
        continue;
      }
      var c = v[k];
      if (!c || typeof c !== 'object') continue;
      var y = _stripIdentity(c, path + '.' + k, dropped);
      if (y !== c) {
        if (out === v) out = _shallow(v);
        out[k] = y;
      }
    }
    return out;
  }

  var _allowSets = {};
  function allowSet(block) {
    if (!_allowSets[block]) {
      var set = {};
      var keys = ALLOW[block] || [];
      for (var i = 0; i < keys.length; i++) set[keys[i]] = true;
      _allowSets[block] = set;
    }
    return _allowSets[block];
  }

  /** Is `key` declared for `block`? The one question every caller asks. */
  function allows(block, key) {
    return allowSet(block)[key] === true;
  }

  /* A4 (Tern batch 59) — the shape a DECLARED child block must have. `project` hands a non-object
     back untouched, which is right at the envelope (the caller decides) and wrong one layer down: a
     string under `provenance.inputs[]` came back as itself, so a filename survived a scrub that
     projects only objects. Below the envelope a non-object, non-null child is refused: dropped and
     named, as the array-key rule just below does for a non-array value. `null` is an absence the
     node wrote, and it passes as `null`. */
  function _childShapeOk(v) {
    return v == null || (typeof v === 'object' && !Array.isArray(v));
  }

  /**
   * Project one block onto its allow-list, recursing into declared child blocks.
   * PURE: reads `obj`, writes nothing, returns a fresh object. Every removed key is pushed onto
   * `dropped` as a dotted path, so the caller can report the absence rather than hide it.
   *
   * @param {string} block  a key of ALLOW
   * @param {*} obj         the block to project (a non-object comes back untouched here; one layer down it is refused, see `_childShapeOk`)
   * @param {string} path   dotted path of `obj` for the drop report ('' for the envelope)
   * @param {string[]} dropped  OUT — collects the dotted path of every dropped key
   */
  function project(block, obj, path, dropped) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
    var children = BLOCK_CHILDREN[block] || {};
    var childArrays = BLOCK_CHILD_ARRAYS[block] || {};
    var out = {};
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var here = path ? path + '.' + k : k;
      if (!allows(block, k)) {
        if (dropped) dropped.push(here);
        continue;
      }
      var guard = (GUARDS[block] || {})[k];
      if (guard && !guard(obj[k])) {
        if (dropped) dropped.push(here);
        continue;
      }
      if (childArrays[k]) {
        /* A declared array of blocks. A non-array value under an array key is NOT coerced — it is
           dropped and named, because a shape nobody declared is exactly what fail-closed means. */
        if (!Array.isArray(obj[k])) {
          if (dropped) dropped.push(here);
          continue;
        }
        var arr = [];
        for (var j = 0; j < obj[k].length; j++) {
          /* A refused element keeps its POSITION as `null`, because an element's index is the
             night or the session it describes, and a removal would shift every later one. */
          if (!_childShapeOk(obj[k][j])) {
            if (dropped) dropped.push(here + '[]');
            arr.push(null);
            continue;
          }
          arr.push(project(childArrays[k], obj[k][j], here + '[]', dropped));
        }
        out[k] = arr;
      } else if (children[k]) {
        if (!_childShapeOk(obj[k])) {
          if (dropped) dropped.push(here);
          continue;
        }
        out[k] = project(children[k], obj[k], here, dropped);
      } else {
        out[k] = _stripIdentity(obj[k], here, dropped);
      }
    }
    return out;
  }

  var ExportSchema = {
    ALLOW: ALLOW,
    ELEMENT_ARRAYS: ELEMENT_ARRAYS,
    BLOCK_CHILDREN: BLOCK_CHILDREN,
    BLOCK_CHILD_ARRAYS: BLOCK_CHILD_ARRAYS,
    GUARDS: GUARDS,
    SCHEMA_PRESENCE: SCHEMA_PRESENCE,
    IDENTITY_KEYS: IDENTITY_KEYS,
    RECORDING_DROPS: RECORDING_DROPS,
    allows: allows,
    project: project
  };
  root.ExportSchema = ExportSchema;
  if (typeof module !== 'undefined' && module.exports) module.exports = ExportSchema;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : /** @type {any} */ (this));
