/*
 * eegdex-stage-model.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * EEGDex — the prepared input and the refusal rule of the stage model. `window.EEGSTAGE`.
 *
 * ── WHAT THIS FILE IS, AND WHAT LEFT IT ───────────────────────────────────────
 * This file held the evaluator of the fitted formula, schema `tepna.stage-formula/1`, until
 * 2026-12-10. The formula left EEGDex on that day (`briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`,
 * unit KL-4b), and its design blocks, its passes and `evaluate` left this file with it.
 * Three things stay, because the evaluator of the net (`eegdex-stage-net.js`) calls them:
 *   - `rows`, which widens a night of 35 columns with `time_of_night`;
 *   - `prepare`, which delegates to `stage-formula.js`;
 *   - `stages`, which reads a posterior that the CALLER gives and applies the refusal rule.
 * This file evaluates no model and holds no coefficient.
 *
 * ── ABSENCE (§∅) ─────────────────────────────────────────────────────────────
 * The prepared input tolerates a gap by design: `prepare` puts a 0 in the place of
 * every absent input and carries the missing share as a column. That keeps the
 * arithmetic finite, and it is exactly the substitution that §∅ forbids a
 * surface to report as a measurement. `stages()` therefore reads the posterior
 * and reports `null` with a named reason where the epoch does not describe a
 * measured stretch of signal. The step runs AFTER the posterior, so the parity
 * assertions still compare every posterior the caller gives.
 */
(function (root) {
  'use strict';

  const NB = 35;
  const NAMED = ['eeg.lp.delta', 'eeg.lp.theta', 'eeg.lp.alpha', 'eeg.lp.sigma', 'eeg.lp.beta', 'eeg.hj.mob', 'eeg.sef95', 'eeg.ev.sw', 'eeg.ev.spd', 'eeg.ev.eye', 'eeg.ev.hf', 'eeg.r.delta_beta'];
  const SCHEMA = 'tepna.stage-formula/1';

  function _isNum(v) {
    return v !== null && v !== undefined && Number.isFinite(v);
  }

  // -- the prepared inputs -----------------------------------------------------

  /* ── THE ENGINE IS ONE ENGINE ────────────────────────────────────────────────
     `prepare`, `pfeat55` and `softmax` are node-agnostic, and they live in
     `stage-formula.js` under `window.DexStageFormula`. This file held a second
     copy of all three until 2026-11-30, and two copies can drift: a drift moves
     a scored hypnogram without moving a test. So the three below are thin
     delegations, and the file keeps only what is EEG: the four design kinds,
     the 35 named inputs and the node's own refusal rule.

     RESOLVED AT CALL TIME, NEVER AS A TOP-LEVEL ALIAS. `stage-formula.js` is
     not a spine module, so a realm may legally not carry it; a top-level alias
     would throw at module evaluation and take `window.EEGSTAGE` with it, where
     a call-time lookup names the absent file to the one caller that needs it.
     `eegdex-stage-net.js` reaches for `EEGSTAGE` the same way. */
  function _engine(what) {
    const S = root.DexStageFormula;
    if (!S) throw new Error('eegdex-stage-model.js needs stage-formula.js in the same realm for ' + what + ', and it is absent');
    return S;
  }

  /* n x 36 with absences in, n x 38 of 32-bit floats out. The engine's default block list IS
     this file's fixed block of 35 (Kestrel, board #10180 item 2), which is what keeps every
     EEG posterior byte-identical across the delegation. That default belongs to another file
     now, so this file ASSERTS its shape rather than trusting it: a model line fitted on other
     inputs that changed the default would otherwise move this night's miss column and its
     presence flag in silence. */
  function prepare(F) {
    const S = _engine('prepare');
    const bl = S.DEFAULT_BLOCKS;
    if (!(bl && bl.length === 1 && bl[0].first === 0 && bl[0].count === NB)) {
      throw new Error('the engine default is not the single block of ' + NB + ' inputs this file was fitted on');
    }
    return S.prepare(F, bl);
  }

  // -- the second pass's posterior columns -------------------------------------

  function pfeat55(p) {
    return _engine('pfeat55').pfeat55(p);
  }

  // -- the passes --------------------------------------------------------------

  function softmax(Z) {
    return _engine('softmax').softmax(Z);
  }

  // -- the evaluator ------------------------------------------------------------

  function _rows(F) {
    if (!Array.isArray(F) || !F.length) throw new Error('the night holds no epoch');
    const w = F[0].length;
    if (w === NB) {
      const n = F.length;
      return F.map((r, i) => r.concat([i / n]));
    }
    if (w !== NB + 1) throw new Error('an epoch holds ' + w + ' values, not ' + NB + ' or ' + (NB + 1));
    return F;
  }

  // -- absence (ABSENCE IS NULL, after the posterior) --------------------------
  //
  // The prepared input itself tolerates a gap: `prepare` puts 0 in the place of every
  // absent input and carries the missing share as a column of its own. That
  // keeps the arithmetic finite, and it is exactly the substitution that §∅ of
  // CLAUDE.md forbids a SURFACE to report as a measurement. So this step reads
  // the posterior the caller gave, and it reports `null` where the epoch does
  // not describe a measured stretch of signal.
  //
  // THE LINE IS THE FORMULA'S OWN. `end_of_night38` holds the night's reference
  // population to the epochs whose missing share is under 0.5, so the fit itself
  // states where an epoch stops describing the signal. This step reads the same
  // 0.5 and derives nothing from the night it judges.
  //
  // A night with no measured block value at all refuses on every epoch, because
  // `present` is then 0 and every design column rests on a substituted zero.
  // THE DENOMINATOR IS THE EPOCH'S 36 INPUTS, which is the population that
  // `end_of_night38` counts (board #8491): the 35 feature columns and
  // `time_of_night`. Exactly half absent refuses; one more measured input
  // scores. The count below reads FINITENESS, so a non-finite input counts as
  // absent here. `prepare` keeps its own `miss` column as the fit wrote it,
  // where an infinity counts as measured, because the posterior must reproduce
  // the fit's own numbers.
  const MISS_REFUSE = 0.5;

  function stages(model, F, post) {
    /* THE POSTERIOR COMES FROM THE CALLER since 2026-12-10. This file held the evaluator of the
       fitted formula until then, and a call without a posterior ran it. */
    if (!post) throw new Error('EEGSTAGE.stages needs the posterior of the caller, and this file evaluates no model');
    const p = post;
    const rows = _rows(F);
    const classes = p.classes;
    const n = rows.length;
    const nInputs = rows[0].length;
    let nightMeasured = false;
    for (let i = 0; i < n && !nightMeasured; i++) {
      for (let j = 0; j < NB; j++) {
        if (_isNum(rows[i][j])) {
          nightMeasured = true;
          break;
        }
      }
    }
    const out = [];
    for (let i = 0; i < n; i++) {
      let nMeasured = 0;
      for (let j = 0; j < nInputs; j++) if (_isNum(rows[i][j])) nMeasured++;
      const miss = (nInputs - nMeasured) / nInputs;
      let reason = null;
      if (!nightMeasured) reason = 'no-measured-signal';
      else if (miss >= MISS_REFUSE) reason = 'under-half-measured';
      if (reason) {
        out.push({ stage: null, reason: reason, nMeasured: nMeasured, nInputs: nInputs, posterior: null });
        continue;
      }
      const row = p.posterior[i];
      let k = 0;
      for (let j = 1; j < row.length; j++) if (row[j] > row[k]) k = j;
      out.push({
        stage: classes[k],
        reason: null,
        nMeasured: nMeasured,
        nInputs: nInputs,
        posterior: row
      });
    }
    const scored = out.filter((e) => e.stage !== null).length;
    return { id: p.id, classes: classes.slice(), epochs: out, scored: scored, refused: n - scored };
  }

  root.EEGSTAGE = {
    SCHEMA: SCHEMA,
    NAMED: NAMED,
    /* The widening step that runs before `prepare`: a night of 35 columns gains
       `time_of_night` as the 36th. EXPORTED for `eegdex-stage-net.js`, which prepares the
       same inputs from the same raw columns and may not hold a second copy of this rule. */
    rows: _rows,
    prepare: prepare,
    pfeat55: pfeat55,
    softmax: softmax,
    stages: stages,
    MISS_REFUSE: MISS_REFUSE
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
