/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   PpgDex · METRIC REGISTRY DATA  (ppgdex-registry.js)
   ────────────────────────────────────────────────────────────────────────
   Per-node DATA map for the System-Cohesion layer (COHESION-ROLLOUT-BRIEF).
   LOCAL to PpgDex — clone of oxydex-registry.js; SHARED logic lives in
   metric-registry.js. Labels mirror the ppgdex-app.js render + ppgdex-cross.js
   defs so the registry and the self-describing envelope never diverge.

   PpgDex = raw wrist-PPG → PPI → HRV + pulse-wave morphology. Optical pulse
   intervals give valid time-domain HRV; morphology/reflection indices are more
   device-dependent → emerging.

   Evidence (brief §3):
     measured     : direct optical/quality stats — Pulse HR, perfusion index, rise time,
                    motion-rejected %, % analyzable, correction %, mean SQI
     validated    : established HRV from PPI — rMSSD, SDNN, ln rMSSD, pNN50
     emerging     : device-dependent — dicrotic notch, augmentation index, CVHR index, DFA α1
     experimental : (the HRV Score composite was REMOVED 2026-12-23, board #19919)
     heuristic    : population projections — VO₂max estimate (ANS age REMOVED
                    2026-06-21, external-review WP-A)
   Load AFTER metric-registry.js, BEFORE ppgdex-render.js.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  var PPG_REGISTRY = {
    /* ── MEASURED — direct optical reading / quality statistic ─────────────── */
    hr: { label: 'Pulse HR', unit: 'bpm', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: 'Mean heart rate — direct from pulse-peak intervals' },
    pi: { label: 'Perfusion Idx', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'AC/DC perfusion index — direct optical contact measure' },
    /* MET-10a (owner order 2026-12-12, board #15054) · the night's distribution of the per-epoch
       perfusion index. `measured`: each is an order statistic of the direct AC/DC reading above, with
       no model between them. `piEpochs` in the same block is the population; a null names its cause in
       `piPercentileReason`. */
    piP5: {
      label: 'Perfusion Idx p5',
      emittedAt: 'quality.piP5Pct',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: '5th percentile of the per-epoch AC/DC perfusion index, linear between order statistics — direct optical contact measure'
    },
    piP50: {
      label: 'Perfusion Idx median',
      emittedAt: 'quality.piP50Pct',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Median of the per-epoch AC/DC perfusion index — direct optical contact measure'
    },
    piP95: {
      label: 'Perfusion Idx p95',
      emittedAt: 'quality.piP95Pct',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: '95th percentile of the per-epoch AC/DC perfusion index, linear between order statistics — direct optical contact measure'
    },
    riseTime: { label: 'Rise time', unit: 'ms', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Foot→systolic-peak rise time — direct pulse-wave timing' },
    motion: { label: 'Motion-rejected', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'ACC+GYRO motion-gated rejection — direct quality stat' },
    analyzable: { label: '% Analyzable', unit: '%', goodDirection: 'up', depth: 'basic', evidence: 'measured', cite: 'Fraction of recording analyzable — direct coverage' },
    correction: { label: 'Correction', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'PPIs corrected during cleaning — direct quality stat' },
    meanSqi: { label: 'Mean SQI', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Mean signal-quality index — direct per-pulse quality' },
    cleanPulses: { label: 'Clean pulses', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: '% pulses with SQI ≥ 0.5 — direct quality statistic' },
    motionIdx: { label: 'Mean motion idx', unit: '', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Mean ACC-variance∪GYRO motion index — direct from inertial sensors' },
    /* ── THE SIGNAL-QUALITY TABLE'S OWN FACTS (SIGNAL-QUALITY-TABLE-2026-11-14 §3) ──────────────────
       One id per fact of the table, because a surfaced number carries a badge and a new surface
       inherits nothing. Every one is `measured` — a census of the captured samples, a population
       this node placed, or a rate read off two clocks — and a fact this node does not compute keeps
       the grade of the measurement, with a null value and its named reason beside it (§∅). The
       `nodeSqi` row of the table badges this node's EXISTING `meanSqi` id, so no second id stands
       for one number. */
    coverage: {
      label: 'Coverage',
      emittedAt: 'signalQuality.channels.ppg.coverage.value',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Covered share of the recorded envelope — direct segment census'
    },
    sqEpochs: {
      label: 'Epoch population',
      emittedAt: 'signalQuality.channels.ppg.epochs.value',
      unit: 'windows',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Windows the per-window walk accepted — direct count'
    },
    sqTiming: {
      label: 'Axis rate',
      emittedAt: 'signalQuality.channels.ppg.timing.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Device rate against the host axis — direct from the anchor pairs (Clock Contract §7)'
    },
    sqDrift: {
      label: 'Night drift',
      emittedAt: 'signalQuality.channels.ppg.drift.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Whole-night rate against a named reference — absent here, and the cell names why'
    },
    sqReference: {
      label: 'Reference Δ',
      emittedAt: 'signalQuality.channels.ppg.reference.value',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mean self interval against the device’s own mean interval — direct comparison'
    },
    sqFlatline: {
      label: 'Flatline share',
      emittedAt: 'signalQuality.channels.ppg.flatline.value',
      unit: '% of samples',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Share of the stream inside a held run — direct census'
    },
    sqRail: {
      label: 'Rail census',
      emittedAt: 'signalQuality.channels.ppg.rail.value',
      unit: 'samples at the rail',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Samples inside a run pinned to a detected rail — direct census'
    },
    sqSnr: {
      label: 'In-band SNR',
      emittedAt: 'signalQuality.channels.ppg.snr.value',
      unit: 'ratio',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'In-band against out-of-band power over the scorer’s own window — direct ratio'
    },
    sqMains: {
      label: 'Mains ratio',
      emittedAt: 'signalQuality.channels.ppg.mains.value',
      unit: 'ratio to in-band power',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mains-band power against in-band power — absent here, and the cell names why'
    },
    sqSidecarState: {
      label: 'Sidecar state',
      emittedAt: 'signalQuality.sidecars.0.state',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Whether this validity sidecar was read, and why when it was not — direct read'
    },
    /* ── THE DEVICE'S OWN BEATS AS A REFEREE (owner order 2026-10-04) ────────────────────────────────
       `measured` tier, and each of the three is a different KIND of number, which is why they are three
       entries and not one. `beatLatency` is a DEVICE PROPERTY — the firmware's detection lag, ~184–200 ms
       on the real corpus — so `goodDirection` is deliberately absent rather than 'down': a larger lag is
       not a worse recording, and a badge implying otherwise would invite tuning our detector to shrink
       someone else's constant. The two that ARE quality are the dispersion about that lag and the
       latency-invariant interval delta. ⚠️ SAME SENSOR, SAME STREAM (`R5-HR-TRIPLET-REFERENCE` §4): a
       second ESTIMATOR, not a second sensor, so none of these is evidence of device independence. */
    beatLatency: {
      label: 'Device beat lag',
      unit: 'ms',
      depth: 'advanced',
      evidence: 'measured',
      cite: "Median firmware-marker minus our detected foot — the ring's own detection latency, not an error (O2RING-PROTOCOL §156)"
    },
    beatLatencyMad: {
      label: 'Beat lag MAD',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'MAD of that lag — the agreement; one ADC sample at 125.000 Hz is 8 ms and a disagreement under one sample is not detectable'
    },
    beatPpiDelta: {
      label: 'Beat PPI Δ',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Median |our PPI − device PPI| — latency-invariant, the statistic comparable to ECGDex rr_delta_median ≤ 8 ms'
    },
    accHz: { label: 'ACC Hz', unit: 'Hz', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Accelerometer sample rate — direct device statistic' },
    gyroHz: { label: 'GYRO Hz', unit: 'Hz', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Gyroscope sample rate — direct device statistic' },
    agreement: { label: 'Agreement', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Self-PPI vs device-PPI mean agreement — direct validation statistic' },
    meanAbsDev: { label: 'Mean abs dev', unit: 'ms', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'Self-vs-device mean absolute PPI deviation — direct' },
    meanPPI: { label: 'Mean PPI', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Mean pulse-to-pulse interval — direct from the optical waveform' },
    ledAgreement: {
      label: 'LED agreement',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: '3-LED optical consensus — % of kept beats where ≥2 of 3 LED channels place a systolic peak within ±50 ms (optical bSQI); direct quality statistic'
    },

    ppiAgreementPct: {
      label: 'PPI fiducials',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Ratio of the foot-timed and peak-timed median intervals — direct quality statistic, as LED agreement'
    },

    cadenceDoubtPct: {
      label: 'Cadence doubt',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Share of the 30 s cadence windows where a division by 2 ran, on any pass, at 0.95 of the peak autocorrelation or less, so the rate can be two times the true one. The low edge is the bar of the pass (SUBH_FRAC 0.4, then SUBH_REPEAT_FRAC 0.8). The band is set on made-up pulses only'
    },

    /* ── VALIDATED — established HRV from pulse-peak intervals ──────────────── */
    rmssd: { label: 'rMSSD', unit: 'ms', goodDirection: 'up', depth: 'basic', evidence: 'validated', cite: 'RMSSD — short-term parasympathetic HRV (Task Force 1996)' },
    /* THE SECOND TIMING IS A COMPARISON, SO ALL THREE TAKE ONE GRADE. `rmssdSpine` rests on the beat times
       of the main program, but on fewer beats, and it stands beside `rmssdAligned` only. A higher grade
       would read as a better main value. No test covers a device that this node reads. */
    rmssdAligned: {
      label: 'rMSSD from the whole pulse shape',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Each pulse moves until it fits the mean shape of the 30 pulses on each side. Tested on older adults in quiet sleep with a wired finger sensor, not on a ring'
    },
    rmssdSpine: {
      label: 'rMSSD from the pulse foot, same beats',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'The beat times of the main program over the same pairs of intervals as the value from the whole pulse shape. For the comparison only'
    },
    rmssdAlignedWindows: {
      emittedAt: 'hrv.timingCompare.windows',
      label: '5 min windows used',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Windows with 100 pairs of intervals or more and a median interval of 700 ms or more. The limit of 700 ms comes from made-up waves'
    },
    sdnn: { label: 'SDNN', unit: 'ms', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'SDNN — overall HRV (Task Force 1996)' },
    /* The Allan-deviation slope of the disagreement between our beat detector and the device firmware's.
       EMERGING, not validated: overlapping Allan deviation is itself a standard, cited instrument
       (NIST SP 1065), but applying it to two DETECTORS rather than two oscillators is this suite's own
       construction and has no external validation behind it — the tier tracks the application, not the
       statistic. Deliberately not `measured`: it is an inference about detector noise, not a reading. */
    detectorStability: {
      label: 'Detector stability',
      unit: 'slope',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'Overlapping Allan deviation of the self-vs-firmware beat-time difference; slope names the noise type (Riley, NIST SP 1065, 2008)'
    },
    lnRMSSD: { label: 'ln rMSSD', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'Log-RMSSD — readiness HRV scale' },
    pnn50: { label: 'pNN50', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'pNN50 — % successive PPI > 50 ms (Task Force 1996)' },
    sd1: { label: 'SD1', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'Poincaré SD1 — short-term HRV (≈ RMSSD/√2)' },
    sd2: { label: 'SD2', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'Poincaré SD2 — long-term HRV dispersion' },
    triIdx: {
      label: 'Triangular index',
      unit: '',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'validated',
      cite: 'HRV triangular index — geometric time-domain HRV (Task Force 1996); PPI-derived but robust, not subject to the PRV frequency-domain caveat'
    },

    /* ── EMERGING — published, device-dependent ────────────────────────────── */
    dicrotic: { label: 'Dicrotic notch', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'emerging', cite: 'Dicrotic-notch detection — pulse-wave reflection, device-dependent' },
    ai: { label: 'Aug. index', unit: '%', goodDirection: 'down', depth: 'research', evidence: 'emerging', cite: 'Augmentation index — arterial reflection, device-dependent' },
    reflectionIdx: {
      label: 'Reflection index',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'PPG reflection index (diastolic÷systolic peak) — wave reflection / stiffness proxy, device-dependent'
    },
    sdppgBA: {
      label: 'SDPPG b/a',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: '2nd-derivative PPG b/a ratio (Takazawa 1998) — arterial-stiffness/aging proxy, rises toward 0 with stiffness; device-dependent'
    },
    agingIdx: {
      label: 'Aging index',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'SDPPG aging index (b−c−d−e)/a (Takazawa 1998) — vascular-aging proxy, device-dependent'
    },
    notchTime: { label: 'Notch time', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Foot→dicrotic-notch timing — direct pulse-wave fiducial' },
    pulseWidth: { label: 'Pulse width', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Pulse width at half systolic amplitude — direct pulse-wave timing' },

    /* ── EXPERIMENTAL · FINGER SITE — same algorithm, DIFFERENT SITE ⇒ the grade is RE-EARNED ──
       PPGDEX-O2RING-FINGER-SITE §5, per CLAUDE.md §🎫 and LITERATURE-USE-POLICY: a tier is never
       inherited on "same code". These ids exist so the O2Ring finger pleth cannot silently pick up
       the Verity wrist entries above — note `notchTime`/`pulseWidth` sit at `measured` for the
       wrist, which is exactly the inheritance §5 forbids.

       Why the finger site enters LOWER, and it is NOT bit depth (§2.3 corrected that claim): the
       ring AC-couples and gain-normalises ON-DEVICE, so an UNKNOWN VENDOR TRANSFER FUNCTION sits in
       the chain. Shape metrics — notch timing, augmentation index, SDPPG derivatives — are exactly
       the quantities such a filter distorts, and it cannot be characterised from our side until the
       tri-device corpus is run. Timing/rate metrics are unaffected and keep their own grades: HR,
       PPI and rate-domain HRV come off the SAME audited pipeline and are NOT re-tiered here.
       Promote only on evidence that the finger pleth reproduces plausible fiducials. */
    /* ── DORMANT BY DESIGN — declared, graded, and NOT COMPUTED (21 entries) ────────────────────
       `dormant: true` marks a metric this registry PRE-DECLARES: the grade and citation are settled
       so that when the per-site split ships it inherits a reviewed tier instead of inventing one at
       the point of use. Nothing computes these, nothing renders them, and no guide card exists.

       WHY THE FLAG, rather than leaving the intent in the prose above: measured 2026-08-17, these 21
       are 32 % of this node's registry, and NOTHING machine-readable said so. A dormant grade can
       drift — a later edit, a fleet-wide tier sweep, a copy-paste from a live sibling — with no gate
       able to see that the entry was never in service. The flag makes the intent checkable, and
       `ppgdex · dormant-registry` asserts both halves: a dormant metric has NO guide card, and a
       non-dormant one is not silently parked.

       ⚠ DORMANT IS NOT A LOWER TIER. Each carries its real `evidence` (`experimental` here, for the
       reason the block below states — the ring's unknown on-device transfer function). Promotion is
       removing the flag when the metric ships, not editing the grade. */
    dicroticFinger: {
      dormant: true,
      label: 'Dicrotic notch (finger)',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Dicrotic-notch detection at the O2Ring FINGER site — unknown on-device transfer function; enters below the wrist grade until the tri-device corpus validates it (PPGDEX-O2RING-FINGER-SITE §5)'
    },
    aiFinger: {
      dormant: true,
      label: 'Aug. index (finger)',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Augmentation index at the O2Ring FINGER site — reflection timing is site-sensitive AND filtered on-device; not the wrist-validated quantity (PPGDEX-O2RING-FINGER-SITE §5)'
    },
    reflectionIdxFinger: {
      dormant: true,
      label: 'Reflection index (finger)',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'PPG reflection index at the O2Ring FINGER site — diastolic÷systolic amplitude ratio, distorted by the ring’s on-device AC-coupling/gain normalisation (PPGDEX-O2RING-FINGER-SITE §5)'
    },
    sdppgBAFinger: {
      dormant: true,
      label: 'SDPPG b/a (finger)',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: '2nd-derivative PPG b/a (Takazawa 1998) at the O2Ring FINGER site — a 2nd derivative amplifies any unknown filter in the chain, so the wrist’s emerging grade is not inherited (PPGDEX-O2RING-FINGER-SITE §5)'
    },
    agingIdxFinger: {
      dormant: true,
      label: 'Aging index (finger)',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'SDPPG aging index (b−c−d−e)/a (Takazawa 1998) at the O2Ring FINGER site — same 2nd-derivative caveat as sdppgBAFinger (PPGDEX-O2RING-FINGER-SITE §5)'
    },
    notchTimeFinger: {
      dormant: true,
      label: 'Notch time (finger)',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Foot→dicrotic-notch timing at the O2Ring FINGER site — the wrist entry is `measured`, which a site change does NOT confer: notch LOCATION is what an unknown on-device filter moves (PPGDEX-O2RING-FINGER-SITE §5)'
    },
    pulseWidthFinger: {
      dormant: true,
      label: 'Pulse width (finger)',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Pulse width at half systolic amplitude, O2Ring FINGER site — amplitude-referenced, so on-device gain normalisation moves the half-amplitude crossing (PPGDEX-O2RING-FINGER-SITE §5)'
    },
    /* ── ANKLE site (PPGDEX-SITE-WIRING §2) ──────────────────────────────────────────────────────
       A Verity Sense is a STRAP. On this deployment it is worn on the LEFT ANKLE, and the parser
       cannot recover that from the waveform — three optical columns say "Verity", not "wrist".

       The ankle is not a milder wrist. It sits much further along the arterial tree, so the
       reflected wave returns at a different delay relative to the systolic peak, and the vessels
       are stiffer and smaller. Every quantity below is DEFINED by that relationship, so a
       wrist-validated grade does not survive the move — the same §5 reasoning that put the O2Ring
       finger entries below the wrist, for a different physical reason (there it was an unknown
       on-device filter; here it is a genuinely different pulse). Timing/rate metrics are again
       untouched: HR, PPI and rate-domain HRV come off the same audited pipeline and do not care
       where on the body the beat was seen. */
    dicroticAnkle: {
      dormant: true,
      label: 'Dicrotic notch (ankle)',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Dicrotic-notch detection at an ANKLE site — notch visibility falls with distance from the heart and rising vessel stiffness; the wrist grade is not inherited (PPGDEX-SITE-WIRING §2)'
    },
    aiAnkle: {
      dormant: true,
      label: 'Aug. index (ankle)',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Augmentation index at an ANKLE site — AI is DEFINED by reflected-wave arrival relative to the systolic peak, and that timing is exactly what moves down the arterial tree; not the wrist-validated quantity (PPGDEX-SITE-WIRING §2)'
    },
    reflectionIdxAnkle: {
      dormant: true,
      label: 'Reflection index (ankle)',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'PPG reflection index at an ANKLE site — diastolic÷systolic amplitude ratio, and the reflection it measures is site-determined (PPGDEX-SITE-WIRING §2)'
    },
    sdppgBAAnkle: {
      dormant: true,
      label: 'SDPPG b/a (ankle)',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: '2nd-derivative PPG b/a (Takazawa 1998) at an ANKLE site — Takazawa\u2019s norms are finger-derived and a 2nd derivative amplifies any waveform difference; the wrist grade is not inherited (PPGDEX-SITE-WIRING §2)'
    },
    agingIdxAnkle: {
      dormant: true,
      label: 'Aging index (ankle)',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'SDPPG aging index (b−c−d−e)/a (Takazawa 1998) at an ANKLE site — same site-transfer caveat as sdppgBAAnkle (PPGDEX-SITE-WIRING §2)'
    },
    notchTimeAnkle: {
      dormant: true,
      label: 'Notch time (ankle)',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Foot→dicrotic-notch timing at an ANKLE site — the wrist entry is `measured`, which a site change does NOT confer: notch timing is the single quantity most directly moved by arterial distance (PPGDEX-SITE-WIRING §2)'
    },
    pulseWidthAnkle: {
      dormant: true,
      label: 'Pulse width (ankle)',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Pulse width at half systolic amplitude, ANKLE site — peripheral pulses broaden and steepen with distance, so the wrist `measured` grade does not transfer (PPGDEX-SITE-WIRING §2)'
    },
    /* ── ASSUMED site — the site was NEVER OBSERVED (PPGDEX-SITE-WIRING §3) ──────────────────────
       `site` is derived from the file LAYOUT: 3 optical columns ⇒ "wrist". That identifies the
       DEVICE (a Verity Sense), not the limb. A strap goes where the wearer puts it, and this
       deployment's went on an ankle while being labelled wrist throughout.

       So when `siteSource` is not `declared`, the site is an assumption, and a site-sensitive
       metric cannot hold a site-validated tier on an assumption. These entries are what an
       undeclared wrist resolves to. They sit at `experimental` because an unknown site could be
       ANY site, so the honest grade is the weakest the metric could deserve.

       Note the deliberate asymmetry with the FINGER entries, which do NOT require a declaration:
       a 1-column O2Ring pleth comes from a finger ring, so there the layout really does fix the
       site. Wrist is the only site this suite infers that the hardware does not guarantee. */
    dicroticAssumed: {
      dormant: true,
      label: 'Dicrotic notch (site assumed)',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Dicrotic-notch detection with the optical site ASSUMED, not observed — the wrist grade rests on a limb nobody confirmed; declare the site to earn it back (PPGDEX-SITE-WIRING §3)'
    },
    aiAssumed: {
      dormant: true,
      label: 'Aug. index (site assumed)',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Augmentation index with the optical site ASSUMED — AI is site-defined, so a wrist tier on an unconfirmed limb is a grade the metric did not earn (PPGDEX-SITE-WIRING §3)'
    },
    reflectionIdxAssumed: {
      dormant: true,
      label: 'Reflection index (site assumed)',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'PPG reflection index with the optical site ASSUMED — the reflection it measures is site-determined (PPGDEX-SITE-WIRING §3)'
    },
    sdppgBAAssumed: {
      dormant: true,
      label: 'SDPPG b/a (site assumed)',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: '2nd-derivative PPG b/a with the optical site ASSUMED — Takazawa norms are site-specific (PPGDEX-SITE-WIRING §3)'
    },
    agingIdxAssumed: {
      dormant: true,
      label: 'Aging index (site assumed)',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'SDPPG aging index with the optical site ASSUMED — same site-transfer caveat as sdppgBAAssumed (PPGDEX-SITE-WIRING §3)'
    },
    notchTimeAssumed: {
      dormant: true,
      label: 'Notch time (site assumed)',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Foot→dicrotic-notch timing with the optical site ASSUMED — `measured` is a claim about a KNOWN fiducial at a KNOWN site (PPGDEX-SITE-WIRING §3)'
    },
    pulseWidthAssumed: {
      dormant: true,
      label: 'Pulse width (site assumed)',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Pulse width at half systolic amplitude with the optical site ASSUMED — pulse shape is site-determined (PPGDEX-SITE-WIRING §3)'
    },
    sd1sd2: { label: 'SD1/SD2', unit: '', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'Poincaré SD1/SD2 ratio — nonlinear short/long-term HRV balance' },
    ellArea: { label: 'Ellipse area', unit: 'ms²', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'Poincaré ellipse area — overall HRV dispersion (geometric)' },
    cvhrIndex: { label: 'CVHR index', unit: '/h', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: 'Cyclical-variation-of-HR index — PPI apnea surrogate' },
    dfaAlpha1: { label: 'DFA α1', unit: '', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'DFA short-term scaling exponent — device/length-dependent' },
    /* Frequency-domain (Lomb–Scargle on PPI = pulse-rate variability). Established HRV method
     (Task Force 1996) BUT PPG-PRV freq-domain is device/motion-dependent and not interchangeable
     with ECG-HRV — esp. LF & under sympathetic load (Schäfer & Vagedes 2013, Int J Cardiol 166:15)
     → emerging, not validated. Time-domain HRV above stays validated; geometric Tri-index too. */
    vlf: {
      label: 'VLF',
      unit: 'ms²',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'VLF power (Lomb–Scargle, PPI) — PRV freq-domain; needs long records, least reliable in short PPG (Schäfer & Vagedes 2013) · calibration corrected 2026-07-19 (§3.1)'
    },
    lf: {
      label: 'LF',
      unit: 'ms²',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'LF power (Lomb–Scargle, PPI) — PRV freq-domain, device/motion-dependent vs ECG-HRV (Schäfer & Vagedes 2013) · calibration corrected 2026-07-19 (§3.1)'
    },
    hf: {
      label: 'HF',
      unit: 'ms²',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'HF power (Lomb–Scargle, PPI) — PRV freq-domain, device-dependent (Schäfer & Vagedes 2013) · calibration corrected 2026-07-19 (§3.1)'
    },
    /* MET-2 (owner order 2026-12-12, board #15054) · the respiration rate this node already exported
       at `hrv.frequency.respRate` with no registry id, so no consumer could badge it. `experimental`:
       the estimator is the HF peak of the pulse-interval spectrum, the same method as ECGDex's
       `respRate`. Held against two effort belts on 2026-12-19 (81 finger-clip recordings of iSLEEPS,
       `pre-statements/2026-12-19-breathing-rate-study.result.md`): bias −1.19 br/min, 79.0 % within 2.
       It missed two of five gates (bias, and the share within 2), so the grade stays `experimental`.
       No run has tested an arm or wrist site. `neutral`: a breathing rate has no better direction. A null names its cause in `respRateReason`. */
    respRate: {
      label: 'Resp Rate',
      emittedAt: 'hrv.frequency.respRate',
      unit: 'br/min',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Respiration rate as the HF peak of the whole-record pulse-interval spectrum (RSA, Lomb–Scargle) — same method as ECGDex respRate. Against two effort belts on 81 finger-clip recordings it read 1.19 br/min too low on average, with 79.0 % within 2 (measured before the rule that refuses a rate with no breath peak was added, and not again since); no other PPG site was tested'
    },
    /* PPGV — the variability of the pulse AMPLITUDE, not of the interval. `experimental`: the source
       validated finger PPG in a clinical cohort, and no site this node reads is in it. `neutral`:
       no severity or direction statement is in scope (brief §3). */
    pavLfPct: {
      label: 'Amplitude LF%',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Pulse-amplitude variability, share of the amplitude variance in the LF waves above the noise — Kiselev et al. 2024, Biomedicines 12(9):2088, doi:10.3390/biomedicines12092088 — measured on finger PPG in cardiac patients; this node reads wrist, arm and forehead, on a per-beat series the paper does not use'
    },
    pavHfPct: {
      label: 'Amplitude HF%',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Pulse-amplitude variability, share of the amplitude variance in the HF waves above the noise — Kiselev et al. 2024, Biomedicines 12(9):2088, doi:10.3390/biomedicines12092088 — measured on finger PPG in cardiac patients; this node reads wrist, arm and forehead, on a per-beat series the paper does not use'
    },
    pavLfhf: {
      label: 'Amplitude LF/HF',
      unit: '',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Pulse-amplitude variability, LF/HF — only where both bands hold a wave above the noise; a healthy value sits near 5, not near 1 as for the interval — Kiselev et al. 2024, Biomedicines 12(9):2088, doi:10.3390/biomedicines12092088 — measured on finger PPG in cardiac patients; this node reads wrist, arm and forehead, on a per-beat series the paper does not use'
    },
    lfhf: {
      label: 'LF/HF',
      unit: '',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'LF/HF sympatho-vagal balance (PPI) — PRV freq-domain diverges from ECG-HRV under load (Schäfer & Vagedes 2013)'
    },
    lfnu: {
      label: 'LF n.u.',
      unit: 'n.u.',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'LF normalized units (PPI) — PRV freq-domain, device-dependent (Schäfer & Vagedes 2013)'
    },
    hfnu: {
      label: 'HF n.u.',
      unit: 'n.u.',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'HF normalized units (PPI) — PRV freq-domain, device-dependent (Schäfer & Vagedes 2013)'
    },
    totalPower: {
      label: 'Total power',
      unit: 'ms²',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Total spectral power (Lomb–Scargle, PPI) — PRV freq-domain, device-dependent (Schäfer & Vagedes 2013)'
    },
    sampEn: {
      label: 'SampEn',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Sample entropy — nonlinear regulatory complexity (Richman & Moorman 2000); length/parameter-dependent'
    },

    /* ── EXPERIMENTAL — PpgDex composite ───────────────────────────────────── */

    /* ── HEURISTIC — population projection / proxy ─────────────────────────── */
    /* ANS Age REMOVED 2026-06-21 (external-review WP-A) — a population age
     regression. VO₂ retained at research depth. The validated rMSSD/SDNN PPG
     HRV bench carries the autonomic story. */
    vo2: { label: 'VO₂max Est', unit: 'ml/kg/min', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'HR-ratio VO₂max estimate — population proxy, not CPET' },
    posture: {
      label: 'Posture',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'how the sensor lies on the arm, from gravity; no body position; wear-site not auto-detected, low reliability'
    }
  };

  var PPG_LABEL_ALIAS = {
    'pulse hr': 'hr',
    'mean hr': 'hr',
    hr: 'hr',
    'pulse rate': 'hr',
    'perfusion idx': 'pi',
    perfusion: 'pi',
    'perfusion index': 'pi',
    'perfusion %': 'pi',
    'rise time': 'riseTime',
    'motion-rejected': 'motion',
    'motion-rej': 'motion',
    'motion rejected': 'motion',
    '% analyzable': 'analyzable',
    analyzable: 'analyzable',
    correction: 'correction',
    'correction rate': 'correction',
    'mean sqi': 'meanSqi',
    'clean pulses': 'cleanPulses',
    'clean beats': 'cleanPulses',
    'mean motion idx': 'motionIdx',
    'motion idx': 'motionIdx',
    'pulses rejected': 'motion',
    'acc hz': 'accHz',
    'gyro hz': 'gyroHz',
    agreement: 'agreement',
    'mean abs dev': 'meanAbsDev',
    'mean ppi': 'meanPPI',
    'led agreement': 'ledAgreement',
    ledagreement: 'ledAgreement',
    '3-led agreement': 'ledAgreement',
    '3-led consensus': 'ledAgreement',
    'led consensus': 'ledAgreement',
    'led agree': 'ledAgreement',
    '3-led agree': 'ledAgreement',
    rmssd: 'rmssd',
    'rmssd from the whole pulse shape': 'rmssdAligned',
    'rmssd from the pulse foot, same beats': 'rmssdSpine',
    'rmssd from the pulse peak, same beats': 'rmssdSpine',
    '5 min windows used': 'rmssdAlignedWindows',
    sdnn: 'sdnn',
    'detector stability': 'detectorStability',
    'ln rmssd': 'lnRMSSD',
    pnn50: 'pnn50',
    sd1: 'sd1',
    sd2: 'sd2',
    'sd1/sd2': 'sd1sd2',
    sd1sd2: 'sd1sd2',
    'ellipse area': 'ellArea',
    'dicrotic notch': 'dicrotic',
    'aug. index': 'ai',
    'augmentation index': 'ai',
    'aug index': 'ai',
    'reflection index': 'reflectionIdx',
    'reflection idx': 'reflectionIdx',
    'sdppg b/a': 'sdppgBA',
    'sdppg ba': 'sdppgBA',
    'b/a': 'sdppgBA',
    'b/a ratio': 'sdppgBA',
    'aging index': 'agingIdx',
    agi: 'agingIdx',
    'notch time': 'notchTime',
    'pulse width': 'pulseWidth',
    'cvhr index': 'cvhrIndex',
    'dfa α1': 'dfaAlpha1',
    'dfa a1': 'dfaAlpha1',
    'triangular index': 'triIdx',
    'tri index': 'triIdx',
    'tri idx': 'triIdx',
    vlf: 'vlf',
    lf: 'lf',
    hf: 'hf',
    'lf/hf': 'lfhf',
    lfhf: 'lfhf',
    'pi p5': 'piP5',
    'perfusion index p5': 'piP5',
    'pi median': 'piP50',
    'perfusion index median': 'piP50',
    'pi p95': 'piP95',
    'perfusion index p95': 'piP95',
    'resp rate': 'respRate',
    'respiration rate': 'respRate',
    'respiratory rate': 'respRate',
    'lf n.u.': 'lfnu',
    'amplitude lf%': 'pavLfPct',
    'amplitude hf%': 'pavHfPct',
    'amplitude lf/hf': 'pavLfhf',
    'lf nu': 'lfnu',
    'hf n.u.': 'hfnu',
    'hf nu': 'hfnu',
    'total power': 'totalPower',
    sampen: 'sampEn',
    'sample entropy': 'sampEn',
    'vo₂max est': 'vo2',
    'vo2max est': 'vo2',
    'est. vo₂max': 'vo2',
    'est. vo2max': 'vo2',
    'est vo₂max': 'vo2',
    posture: 'posture',
    'limb orientation': 'posture',
    'limb position': 'posture'
  };

  function _norm(s) {
    var out = String(s == null ? '' : s).toLowerCase();
    // Strip tags until STABLE, as motiondex-registry.js does: one `<[^>]*>` pass leaves a tag
    // that a nested `<<b>b>` rebuilds (CodeQL js/incomplete-multi-character-sanitization).
    var prev;
    do {
      prev = out;
      out = out.replace(/<[^>]*>/g, '');
    } while (out !== prev);
    return out.replace(/\s+/g, ' ').trim();
  }

  var _labelIdx = null; // lazy label→id index, built once (see idForLabel)
  function idForLabel(label) {
    /* AN EXACT REGISTRY ID RESOLVES TO ITSELF (DEEP-AUDIT-V Tier 3.5 — the camelCase blind spot).
       `_norm` LOWERCASES, so a render site passing a real registry id — `evBadge('usageHours')` —
       normalised to `usagehours`, matched no key and no alias, and fell through to
       `badgeForLabel`'s fabricated-`experimental` fallback. The registry had the metric all along
       and graded it properly: CPAPDex's `residualAHI` and `usageHours` are `measured` and rendered
       `experimental` — a TWO-tier under-grade on the two headline therapy numbers, silent because
       the fallback bypasses `MetricRegistry.entry`'s console.warn. Checking the RAW label first
       only ADDS resolution for tokens that are literally registry keys; every prose label still
       takes the normalise-then-alias path exactly as before. Applied to all EIGHT registry clones
       together — a lone fixed sibling is how the next audit re-finds half of one bug. */
    if (label != null && PPG_REGISTRY[label]) return String(label);
    var k = _norm(label);
    if (PPG_REGISTRY[k]) return k;
    if (PPG_LABEL_ALIAS[k]) return PPG_LABEL_ALIAS[k];
    /* A REGISTRY ENTRY'S OWN `label` IS AN AUTHORITY (DEEP-AUDIT-V §2.8). Resolution checked the
       key and the alias map but never the entries' declared labels — so OXY_REGISTRY.meanPi,
       whose label is literally 'Perfusion Idx' and whose grade is `measured`, did not resolve
       from that exact string and rendered a fabricated `experimental` disc. Matching an entry
       to its own label invents nothing; it uses the grade the registry already declared. Built
       lazily and cached, and it runs LAST so an explicit alias always wins. */
    if (!_labelIdx) {
      _labelIdx = {};
      for (var _lk in PPG_REGISTRY) {
        var _le = PPG_REGISTRY[_lk];
        if (_le && _le.label) {
          var _ln = _norm(_le.label);
          if (_ln && !(_ln in _labelIdx)) _labelIdx[_ln] = _lk;
        }
      }
    }
    return _labelIdx[k] || null;
  }

  var _META_DENY = {
    date: 1,
    start: 1,
    'start (wall clock)': 1,
    end: 1,
    source: 1,
    'sample rate': 1,
    recording: 1,
    'active flags': 1,
    channel: 1,
    'channel used': 1,
    'pulses detected': 1,
    duration: 1,
    tier: 1
  };

  /* Site-aware: resolves the label to its id, then re-scopes that id onto the ACTIVE site before
     asking MetricRegistry for a disc. With no active site set this is identical to the old path. */
  function badgeForLabel(label, fallback) {
    if (!global.MetricRegistry) return '';
    var id = idForLabel(label);
    if (!id) {
      if (fallback && !_META_DENY[_norm(label)]) return global.MetricRegistry.badge('experimental', '');
      return '';
    }
    var d = global.MetricRegistry.entry(PPG_REGISTRY, idForSite(id, ACTIVE.site, ACTIVE.siteSource));
    return global.MetricRegistry.badge(d.evidence, d.cite);
  }

  function depthForLabel(label) {
    var id = idForLabel(label);
    if (!id) return null;
    return global.MetricRegistry ? global.MetricRegistry.entry(PPG_REGISTRY, id).depth : null;
  }

  // ── SITE SCOPING (PPGDEX-O2RING-FINGER-SITE §5) ───────────────────────────────────────────────
  //  Map a base metric id onto its site-scoped entry. `site` comes from the PARSER (a layout fact —
  //  3 optical columns = wrist, 1 = finger), never from a guess.
  //  Deliberately CONSERVATIVE: only ids with a real `<id>Finger` entry are re-scoped. Everything
  //  else — HR, PPI, rate-domain HRV, the quality statistics — falls through to the base id on
  //  purpose, because those come off the same audited pipeline and a site change does not weaken
  //  them. The failure this prevents runs one way only: a finger number wearing a wrist grade.
  var SITE_SUFFIX = { finger: 'Finger', ankle: 'Ankle' };

  /*  `siteSource` is the third arg and OPTIONAL, per CLAUDE.md's back-compat rule — an existing
      two-arg call keeps its exact former meaning.

      THE ASYMMETRY, which is the whole point. `site` is derived from the file LAYOUT, and that
      identifies the DEVICE, not the limb:
        · 1 optical column  ⇒ an O2Ring, which IS a finger ring. The layout really does fix the
          site, so `finger` re-scopes with or without a declaration.
        · 3 optical columns ⇒ a Verity Sense, which is a STRAP and goes wherever the wearer puts
          it. On this deployment that is the LEFT ANKLE, labelled `wrist` throughout. So `wrist`
          is the one site this suite infers that the hardware does not guarantee, and it must be
          DECLARED before it can carry a wrist-validated tier.
      Hence: an undeclared wrist resolves to the `<id>Assumed` entry, not the base id. */
  function idForSite(id, site, siteSource) {
    if (!id || !site) return id;
    var suffix = SITE_SUFFIX[site];
    /* Row 2026-11-15-ppgdex-site-declaration-shared-by-two-devices. This registry holds a tier for
       `finger` and `ankle` only, so EVERY other limb fell through to the BASE id — which is the
       wrist-validated entry. A declared `upper-arm` therefore carried wrist morphology grades, and
       the `forehead` choice that row asks for would have inherited the same borrowed literature.
       A limb this registry cannot grade is `Assumed`. Every `wrist` arm keeps its former reading,
       so the two-arg back-compat promise below still holds exactly. */
    if (!suffix) {
      if (site !== 'wrist') suffix = 'Assumed';
      else if (siteSource && siteSource !== 'declared') suffix = 'Assumed';
    }
    if (!suffix) return id;
    var scoped = id + suffix;
    return Object.prototype.hasOwnProperty.call(PPG_REGISTRY, scoped) ? scoped : id;
  }
  function badgeForSite(id, site, siteSource) {
    if (!global.MetricRegistry) return '';
    var d = global.MetricRegistry.entry(PPG_REGISTRY, idForSite(id, site, siteSource));
    return global.MetricRegistry.badge(d.evidence, d.cite);
  }

  /*  AMBIENT ACTIVE SITE — the fix for the defect that motivated all of the above.
      `idForSite` existed, was gated by the suite, and had NO CALLER: every rendered badge went
      through `badgeForLabel` → `idForLabel` → the BASE id, so an O2Ring finger recording drew the
      wrist grade and the §5 downgrade reached exactly zero pixels. Threading a site argument
      through every `evBadge(label)` call site would have missed the ones nobody enumerated — which
      is how the first hole opened. An ambient site consulted INSIDE `badgeForLabel` closes all of
      them at once, including call sites added later. PpgDex renders one session at a time, so the
      app sets this once per render; `null` restores the pre-existing label-only behaviour. */
  var ACTIVE = { site: null, siteSource: null };
  function setActiveSite(site, siteSource) {
    ACTIVE.site = site || null;
    ACTIVE.siteSource = siteSource || null;
  }
  function activeSite() {
    return { site: ACTIVE.site, siteSource: ACTIVE.siteSource };
  }

  /* #19488 item 3 · ONE BAND TABLE. The cards of `ppgdex-app.js` and the reference guide each
     carried their own grade limits, and five metrics differed. This table states the limits that
     the cards use, and a test holds each card literal equal to it. The guide takes its bands from
     here. The limits are display conventions: they come from no record, and they grade no person.
     `ok` and `warn` are lower limits where a larger value is better; `okBelow` and `warnBelow` are
     upper limits where a smaller value is better; `okLo`..`okHi` is a range. A value outside each
     named limit takes the last grade (`else`). This object is NOT a metric row, so it is separate
     from PPG_REGISTRY and no badge resolver reads it. */
  var PPG_BANDS = {
    hr: { label: 'Pulse HR', unit: 'bpm', badBelow: 40, okHi: 90, warnHi: 100, else: 'bad' },
    analyzablePct: { label: '% Analyzable', unit: '%', ok: 90, warn: 75, else: 'bad' },
    correctionRate: { label: 'Correction', unit: '%', okBelow: 5, warnBelow: 12, else: 'bad' },
    /* SDNN had two limit pairs: from 50 and from 30 on the tile and the table, above 50 and above 35
       on the hero and the bench card. One pair now, read by `PPGProfile.sdnnBand` (Lark M1, #20332). */
    sdnn: { label: 'SDNN', unit: 'ms', ok: 50, warn: 30, else: 'bad' },
    /* The rMSSD has NO flat limit. It takes no grade at all: `PPGProfile.rmssdGrade` names
       why, and the age estimate of the app has no source (Tern #25157 section 3). The pair 30 and 20 stood here
       until the HRV Score left the page, and after that no line read it (Tern #20964). */
    rmssd: { label: 'rMSSD', unit: 'ms', else: 'bad' },
    dfa1: { label: 'DFA α1', unit: '', okLo: 0.9, okHi: 1.2, else: 'warn' }
  };
  global.PPG_REGISTRY = PPG_REGISTRY;
  global.PpgRegistry = {
    REGISTRY: PPG_REGISTRY,
    BANDS: PPG_BANDS,
    ALIAS: PPG_LABEL_ALIAS,
    idForLabel: idForLabel,
    badgeForLabel: badgeForLabel,
    depthForLabel: depthForLabel,
    idForSite: idForSite,
    badgeForSite: badgeForSite,
    setActiveSite: setActiveSite,
    activeSite: activeSite
  };
})(window);
