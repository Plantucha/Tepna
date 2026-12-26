/*
 * dex-contracts.js — Tepna machine-checked contracts (CORE, types-only)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * SIGNAL-ADAPTER-AND-FRONTIER brief · Phase 4a — "types without a build."
 *
 * The cross-layer data shapes declared ONCE, as JSDoc @typedefs, so a coder
 * (human or AI) has a precise, machine-checkable target. Checked CI-only by
 * `tsc --noEmit --checkJs -p tsconfig.json` (see .github/workflows/types.yml) —
 * NO emit, NO shipped build, NO CDN, NO runtime dep. The single-file / offline /
 * system-font invariant (CLAUDE.md, brief §5.3) is untouched: TypeScript is a
 * dev-time CI tool only and ships nothing into any bundle.
 *
 * This file is a plain global SCRIPT (no top-level import/export) so its
 * @typedefs are visible to the other DOM-free CORE scripts under one program.
 * The `SignalFrame` / `SignalFrameProvenance` typedefs live with their code in
 * signal-frame.js (the schema authority `validateFrame` enforces at runtime);
 * this file declares the contracts that have no single owning module:
 *   · GangliorEvent / GangliorNodeExport — the frozen cross-node currency
 *     (CLAUDE.md §Export contract; schema.name "ganglior.node-export").
 *   · AdapterSpec / DetectMatch / RouteResult — the vendor-adapter registry
 *     entry + routing results (signal-adapters.js).
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * One impulse on the Ganglior bus. `t` is a wall-clock string with NO date
 * (consumers reconstruct absolute tMs from recording.startEpochMs's date + t,
 * rolling past midnight); new emitters SHOULD additionally write absolute
 * floating `tMs`. See CLAUDE.md §6 (Export contract).
 * @typedef {Object} GangliorEvent
 * @property {string}            t        wall-clock "HH:MM:SS" (no date)
 * @property {number} [tMs]               absolute floating wall-clock ms (Clock Contract; new emitters)
 * @property {string}            impulse  event kind (e.g. "hrv_drop", "autonomic_surge")
 * @property {string}            node     producing node name (e.g. "PulseDex")
 * @property {number}            conf     0..1 confidence (a SEPARATE axis from sqi)
 * @property {Object} [meta]              node-specific detail bag
 */

/**
 * A node's analysis result on the frozen cross-node seam. The Integrator (and
 * the `fascia` back-compat alias) consume exactly this; nodes never import each
 * other. Sub-objects are intentionally loose ([key:string] bags) — each node
 * fills the blocks it owns and a missing value is `null`, never fabricated.
 * @typedef {Object} GangliorNodeExport
 * @property {{ version:string, hash:string }|null} kernel  DexKernel stamp at export time
 * @property {GangliorExportSchema}     schema       schema descriptor (name is FROZEN)
 * @property {GangliorRecording}        recording    recording-level anchors (floating ms)
 * @property {Object} [hrv]                          time/frequency HRV block, when the node computes it
 * @property {Object} [apnea]                        apnea/CVHR block, when applicable
 * @property {Object} [cardiorespiratory]
 * @property {Object} [personalization]
 * @property {GangliorEvent[]}          ganglior_events  impulses, sorted by tMs
 * @property {Object} [reserved]                     forward-compat placeholders (null until available)
 */

/**
 * SPN-1B · report 356 A1 — THE DECLARATION NOW CARRIES THE KEYS THE SCRUB ALLOWS. The authority on
 * this block is the allow-set at `export-schema.js:154`, which names 14 keys. This typedef declared
 * 8, so `tsc` reded the moment `dex-export.js` named the type over the envelope it scrubs: the code
 * writes `scrubbed` and `scrubDropped`, and the contract knew neither. The seven added below come
 * from that allow-set, and their types come from the committed node-exports: `multiNight` is a
 * boolean, `units` an object, and `provenance` an object or null over 14 files in `uploads/`.
 * `ingest` reaches no allow-set entry, so the scrub drops it and names it in `scrubDropped`.
 * @typedef {Object} GangliorExportSchema
 * @property {"ganglior.node-export"} name   FROZEN schema name (CLAUDE.md)
 * @property {string}  version                schema version (e.g. "2.0")
 * @property {string}  node                   node name
 * @property {string} [nodeVersion]
 * @property {string} [bus]                   "ganglior"
 * @property {string} [generated]             ISO timestamp of export
 * @property {Object} [ingest]                adapter/vendor/device provenance, when ingested via an adapter
 * @property {string} [doc]
 * @property {Object} [units]                 per-metric unit names (metric is canonical; CLAUDE.md §📏)
 * @property {boolean} [multiNight]           the envelope carries a `nights[]` array
 * @property {boolean} [multiRecording]       the envelope carries a `recordings[]` array
 * @property {boolean} [multiSession]         the envelope carries a `sessions[]` array
 * @property {Object|null} [provenance]       build stamp the scrub keeps (integrity, never identity)
 * @property {boolean} [scrubbed]             `DexExport.scrubExport` projected this envelope
 * @property {string[]} [scrubDropped]        dotted block paths the allow-list removed (§∅)
 */

/**
 * SPN-1B · report 356 A1 — THE SHARED TIMING BLOCK NOW HAS A DECLARATION. `DexExport.timingBlock`
 * builds `recording.timing` on every node-export, and `GangliorRecording` declared no such property,
 * so the one block eleven bundles publish reached no contract at all. The keys and the two closed
 * vocabularies below come from the builder itself (`dex-export.js`), and the suite group `one shared
 * timing block` already holds the order. The builder's own prose said FOURTEEN keys while it emitted
 * fifteen: `fsSource` landed later and no count moved with it. Every key is always present, refused
 * or measured, so none is optional here.
 * @typedef {Object} GangliorTiming
 * @property {"device+host"|"host"|"device"|"device-only"|"none"} timingSource  the clock provenance
 * @property {boolean|null} independent      Clock Contract §7: was the host column a SECOND clock?
 * @property {number|null}  anchors          host-device anchor pairs the axis was built from
 * @property {number|null}  spanMs           the span the `ppm` was measured over
 * @property {number|null}  ppm              the smoothed divergence rate
 * @property {number|null}  spanPpm          the same ratio BEFORE the running median
 * @property {"end-to-end-median"|"single-window"|null} ppmEstimator  which arm produced the `ppm`
 * @property {number|null}  ppmUncertainty   sigma-y at this span in ppm, the conservative bound
 * @property {number|null}  resyncs          device-clock resync steps detected
 * @property {number|null}  seams            discontinuities in the PUBLISHED axis
 * @property {number|null}  rate             the sample rate the node SPENDS, after any correction
 * @property {number|null}  rateRaw          the rate it parsed, before the correction
 * @property {boolean|null} rateApplied      did the correction reach the published `rate`?
 * @property {string|null}  fsSource         the label the node gives its rate source, never a measurement
 * @property {string|null}  reason           why a key above is null, or why the source is negative
 */

/**
 * @typedef {Object} GangliorRecording
 * @property {number|null}  startEpochMs   floating wall-clock ms of first valid sample (t0Ms); null = unknown
 * @property {number|null} [offsetMin]     minutes east of UTC, or null (no zone in source)
 * @property {number|null} [durationMin]   what `adaptEnvelopeNode` builds the fusion window from
 * @property {number|null} [spanMin]       ENVELOPE — wall span. null = the source carries no wall clock
 * @property {number|null} [recordedMin]   DATA — what the samples themselves account for
 * @property {string|null} [durationBasis] which of the two `durationMin` equals: "envelope" | "beat-sum"
 * @property {number}      [beats]
 * @property {string}      [source]
 * @property {number|null} [coveragePct]   null = UNMEASURABLE (no envelope), never a defaulted 100
 * @property {GangliorTiming|null} [timing]  the shared timing block `DexExport.timingBlock` builds
 */

/**
 * A registered vendor adapter (brief §2.4). detect() is cheap + side-effect-free
 * and returns a CONFIDENCE 0..1 (NOT a boolean) so the unifier routes to the
 * highest-confidence adapter and surfaces ties. parse() REFERENCES an existing
 * pure node parser (never copies it) and wraps the result via
 * SignalFrame.toSignalFrame → a SignalFrame.
 * @typedef {Object} AdapterSpec
 * @property {string}  id                       unique adapter id (e.g. "polar-rr")
 * @property {string}  signalType               a SignalSpec key ("rr"|"ecg"|"spo2"|"cgm"|"eeg"|"flow"|"hr"|"acc")
 * @property {string} [vendor]                  human vendor/app name
 * @property {(file: { name?: string }) => (string|null)} [vendorOf]  the vendor of THIS file; null when nothing names it
 * @property {string} [device]                  device model
 * @property {(file: { name?: string }, headText: string) => number} detect  confidence 0..1
 * @property {(text: string, ctx?: Object) => SignalFrame}           parse   text → normalized frame
 */

/**
 * One adapter match from detectAdapters(), confidence-clamped to 0..1.
 * @typedef {Object} DetectMatch
 * @property {string}      id
 * @property {AdapterSpec} adapter
 * @property {string}      signalType
 * @property {string|null} [vendor]           null when the adapter cannot name the vendor of the file
 * @property {number}      confidence   0..1
 */

/**
 * The single best route for a file, with the runner-up so callers can flag
 * ambiguity (close confidences) instead of silently picking, and `unknown`
 * when nothing detected (set aside, never guessed).
 * @typedef {Object} RouteResult
 * @property {DetectMatch|null}  best
 * @property {DetectMatch[]}     candidates
 * @property {DetectMatch|null} [runnerUp]
 * @property {boolean}           ambiguous
 * @property {boolean}           unknown
 * @property {string} [reason]   why the head alone rules out a vendor file: 'json-text' or 'tepna-summary-table'
 */

(function (root) {
  'use strict';
  // Inert runtime marker — the contracts above are the payload. No module.exports
  // (keeps this a global SCRIPT so the @typedefs are program-global for checkJs).
  root.DexContracts = { version: '1.0', doc: 'JSDoc contract typedefs; checked CI-only via tsc --checkJs.' };
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
