/*
 * eegdex-stage-net.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * EEGDex — the evaluator of the stage NET, the second model of the same node.
 * `window.EEGNET`. Brief: `briefs/EEGDEX-STAGE-NET-2026-11-28-BRIEF.md`.
 *
 * ── THE NUMBERS ARE DATA, THE CODE IS NOT ────────────────────────────────────
 * A model file of schema `tepna.stage-net/1` carries `mu`, `sd`, the hidden
 * width, the layout of the gates in words, and one tensor set per net. This
 * file holds the ARITHMETIC of that layout and no weight. So a better net is a
 * NEW FILE and no new code, exactly as `eegdex-stage-model.js` is for the
 * formula.
 *
 * ── IT SHARES THE FORMULA'S PREPARED INPUT, AND THAT IS MEASURED ─────────────
 * The fit's loader reads 36 columns (the 35 of block `eeg`, then
 * `time_of_night`), counts the absent share of those 36 as `miss`, sets
 * `present` from the whole night, fills every non-finite value with 0 and cuts
 * to [-8, 8]. That is `EEGSTAGE.prepare` line for line — the same step, not a
 * similar one — so this file CALLS it rather than carrying a second copy that
 * could drift. The net's own extra step is the standardisation `(x - mu) / sd`
 * over all 38 columns, and those numbers live in the model file.
 *
 * `EEGSTAGE` is resolved AT CALL TIME and refused by name. A realm that loads
 * this file without `eegdex-stage-model.js` then says so, rather than throwing
 * at module evaluation where only the browser gates would see it.
 *
 * ── THE NUMBER TYPES ─────────────────────────────────────────────────────────
 * The prepared inputs round to 32-bit floats, because `prepare` is the fit's
 * own step and the fit rounds there. The recurrent part of the fit then runs in
 * 32-bit and its softmax in 64-bit, while this port stays in 64-bit after the
 * rounding. That difference is MEASURED and not assumed: over the 240 epochs of
 * the committed known answer the worst posterior moves by 5.0e-08, against the
 * hand-off's stated tolerance of 1e-4. The rounding of the weights to 6
 * significant digits (`tools/make-eeg-stage-net.mjs`) is the larger of the two
 * and still 2 orders inside it.
 *
 * ── ABSENCE (§∅) ─────────────────────────────────────────────────────────────
 * `prepare` puts a 0 in the place of an absent input and carries the absent
 * share as a column, so the net answers a posterior for an epoch that measured
 * almost nothing. `stages` reads that posterior and REFUSES it: an epoch over
 * the fit's own threshold of half its 36 inputs reads `null` with a named
 * reason, and a night with no measured sample at all names the night. The step
 * runs AFTER the posterior, so the parity assertions still compare every epoch.
 * The rule is `EEGSTAGE.stages`, delegated rather than restated, because one
 * node may not hold two refusal thresholds.
 *
 * ── WHAT THIS FILE IS NOT ────────────────────────────────────────────────────
 * It is not the shipped stager and it surfaces no number. `eegdex-dsp.js` holds
 * the band-power stager, and that stays the default.
 */
(function (root) {
  'use strict';

  const SCHEMA = 'tepna.stage-net/1';
  const NIN = 38; // the 35 columns of block `eeg`, time_of_night, miss, present
  /* THE DESIGN WIDTH the `miss` share divides by: the 36 columns `prepare` received, which are the
     35 of block `eeg` plus `time_of_night`. The two columns `prepare` ADDS (`miss`, `present`) are
     its own record and were never inputs of the night, so a coverage count that divided by NIN
     would report 36 measured of 38 for a fully measured epoch. */
  const NDESIGN = 36;
  const IMISS = NDESIGN; // the column `prepare` writes the absent SHARE of the epoch into
  const NCLASS = 4;
  const EPOCH_S = 30; // the epoch the feature block cuts, in seconds
  const GATES = 3; // reset, update, new — in that row order, which the layout states

  function _need(what) {
    const S = root.EEGSTAGE;
    if (!S || typeof S.prepare !== 'function' || typeof S.stages !== 'function') {
      throw new Error('eegdex-stage-net.js needs eegdex-stage-model.js in the same realm for ' + what + ', and it is absent');
    }
    return S;
  }

  /* EVERY GATE TENSOR OF A BIDIRECTIONAL LAYER, by the name `runPrepared` reads it under. A net that
     lacks one of the four cannot run at all — `_t` throws on the read — so this list is the same
     population the evaluator demands, written once. */
  var REV_KEYS = ['g.weight_ih_l0_reverse', 'g.weight_hh_l0_reverse', 'g.bias_ih_l0_reverse', 'g.bias_hh_l0_reverse'];

  /* §∅ · THE WHOLE-NIGHT REQUIREMENT IS STRUCTURAL, AND NEVER THE FILE'S WORD FOR IT. `netStages`
     read `model.needs_whole_night` alone, so a `tepna.stage-net/1` file that omits the field dropped
     the floor in silence and staged a 40-minute import against a fit whose population was whole
     nights. The file's header states that a better net is a new file and no new code, which is what
     made the omission reachable.
     A reverse gate tensor IS the look-ahead: every net this evaluator can run carries all four, and
     `runPrepared` folds both directions into one answer. So the requirement reads off the weights
     the net actually holds, and `needs_whole_night` only ADDS to it — a file may raise the bar and
     may never lower it. A model with no net, or one net short of its reverse weights, reads false
     here and fails its own read later with a named error rather than staging a cut window. */
  function readsWholeNight(model) {
    if (!model || !Array.isArray(model.nets) || !model.nets.length) return false;
    for (var i = 0; i < model.nets.length; i++) {
      var net = model.nets[i];
      if (!net) return false;
      for (var j = 0; j < REV_KEYS.length; j++) {
        if (net[REV_KEYS[j]] == null) return false;
      }
    }
    return true;
  }

  /* §∅ · A NUMBER THAT IS NOT FINITE IS REFUSED BY ITS NAME AND ITS PLACE. The lengths and the shapes
     were checked and the values were not. JSON has no NaN, so a writer that meets one writes `null`,
     and `null` multiplies as 0: the net then staged the night with four finite probabilities per epoch
     and no error. A text weight made every posterior NaN. */
  function _finite(name, a) {
    let first = -1;
    let bad = 0;
    for (let i = 0; i < a.length; i++) {
      if (Number.isFinite(a[i])) continue;
      if (first < 0) first = i;
      bad++;
    }
    if (bad) {
      const v = a[first];
      const shown = typeof v === 'string' ? JSON.stringify(v) : String(v);
      throw new Error('the model file gives ' + name + '[' + first + '] as ' + shown + ', not a finite number (' + bad + ' of ' + a.length + ' in ' + name + ')');
    }
  }

  function _check(model) {
    if (!model || model.schema !== SCHEMA) {
      throw new Error('the model file reads schema ' + (model && model.schema) + ', not ' + SCHEMA);
    }
    if (!Array.isArray(model.mu) || model.mu.length !== NIN || !Array.isArray(model.sd) || model.sd.length !== NIN) {
      throw new Error('the model file does not carry 38 numbers of mu and 38 of sd');
    }
    _finite('mu', model.mu);
    _finite('sd', model.sd);
    /* The feature block cuts epochs of 30 s and nothing else, so a net of another epoch length, or a
       file that does not state one, reads inputs it was not fitted to. */
    if (model.epoch_seconds !== EPOCH_S) {
      throw new Error('the model file reads epoch_seconds ' + model.epoch_seconds + ', and this node cuts epochs of ' + EPOCH_S + ' s');
    }
    if (!Array.isArray(model.nets) || model.nets.length < 1) throw new Error('the model file carries no net');
    const H = model.hidden;
    if (!(typeof H === 'number' && H > 0 && H === Math.floor(H))) throw new Error('the model file states no whole hidden width');
    if (!Array.isArray(model.classes) || model.classes.length !== NCLASS) {
      throw new Error('the model file names ' + (model.classes || []).length + ' classes, ' + NCLASS + ' expected');
    }
    /* EG-7 · the COUNT is not the NAMES. A file that names `N3` in place of `deep` still has four classes, and
       `sleepArchitecture` tallies only the four keys it knows, so every epoch the model called `N3` left the
       totals with no reason. The stager refuses a file whose class list is not the set it stages into. */
    const want = ['wake', 'light', 'deep', 'REM'];
    for (const w of want) {
      if (model.classes.indexOf(w) < 0) {
        throw new Error('the model file names classes ' + JSON.stringify(model.classes) + ', and the stager reads exactly wake, light, deep and REM');
      }
    }
    /* A FILE MAY NOT CONTRADICT ITS OWN WEIGHTS. `needs_whole_night: false` beside a full set of
       reverse tensors asks the stager to read a cut window with a look-ahead, which no reader could
       reconcile with the answer. The stager refuses the FILE rather than picking one of the two. */
    if (model.needs_whole_night === false && readsWholeNight(model)) {
      throw new Error('the model file states needs_whole_night false and every net carries reverse weights, so the file disagrees with itself');
    }
    return H;
  }

  /* A TENSOR IS READ BY ITS SHAPE and never by its length: a transposed matrix of the same
     length still multiplies, still gives four finite probabilities per epoch, and still stages a
     night. So every read states the rows and the columns it wants. */
  function _t(net, key, rows, cols) {
    const t = net[key];
    if (!t || !Array.isArray(t.shape) || !Array.isArray(t.data)) throw new Error('the model file carries no tensor ' + key);
    const want = cols === undefined ? [rows] : [rows, cols];
    if (t.shape.length !== want.length) throw new Error('tensor ' + key + ' has ' + t.shape.length + ' dimensions, ' + want.length + ' expected');
    for (let i = 0; i < want.length; i++) {
      if (t.shape[i] !== want[i]) throw new Error('tensor ' + key + ' is ' + t.shape.join('x') + ', ' + want.join('x') + ' expected');
    }
    if (t.data.length !== want.reduce((a, b) => a * b, 1)) throw new Error('tensor ' + key + ' holds ' + t.data.length + ' numbers, ' + want.reduce((a, b) => a * b, 1) + ' expected');
    _finite(key, t.data);
    return t.data;
  }

  function _sigmoid(x) {
    return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
  }

  /* ONE DIRECTION of the recurrent unit, in the row order the layout states:
       reset  r = sigmoid(Wir x + bir + Whr h + bhr)
       update z = sigmoid(Wiz x + biz + Whz h + bhz)
       new    g = tanh(Win x + bin + r * (Whn h + bhn))
       h      = (1 - z) * g + z * h
     The reset gate multiplies the RECURRENT half of the new gate only, which is the one place a
     port of this unit goes wrong without changing the shape of the answer. `back` walks the night
     from its end, and writes each state at its own epoch. */
  function _dir(X, n, Wih, Whh, bih, bhh, H, back, out, off, m) {
    const h = new Float64Array(H);
    const gi = new Float64Array(GATES * H);
    const gh = new Float64Array(GATES * H);
    for (let s = 0; s < n; s++) {
      const i = back ? n - 1 - s : s;
      for (let r = 0; r < GATES * H; r++) {
        let a = bih[r];
        const rowOff = r * NIN;
        for (let j = 0; j < NIN; j++) a += Wih[rowOff + j] * X[i * NIN + j];
        gi[r] = a;
        let b = bhh[r];
        const hOff = r * H;
        for (let j = 0; j < H; j++) b += Whh[hOff + j] * h[j];
        gh[r] = b;
      }
      for (let k = 0; k < H; k++) {
        const rst = _sigmoid(gi[k] + gh[k]);
        const upd = _sigmoid(gi[H + k] + gh[H + k]);
        const g = Math.tanh(gi[2 * H + k] + rst * gh[2 * H + k]);
        h[k] = (1 - upd) * g + upd * h[k];
      }
      for (let k = 0; k < H; k++) out[i * m + off + k] = h[k];
    }
  }

  function _softmaxRow(z) {
    let mx = z[0];
    for (let j = 1; j < z.length; j++) if (z[j] > mx) mx = z[j];
    let sum = 0;
    for (let j = 0; j < z.length; j++) {
      z[j] = Math.exp(z[j] - mx);
      sum += z[j];
    }
    for (let j = 0; j < z.length; j++) z[j] /= sum;
    return z;
  }

  function _rows(A) {
    if (A && typeof A.n === 'number' && A.d) return { n: A.n, m: A.m, d: A.d };
    if (!Array.isArray(A) || !A.length) throw new Error('the inputs are neither a prepared matrix nor an array of epochs');
    const n = A.length;
    const m = A[0].length;
    const d = new Float64Array(n * m);
    for (let i = 0; i < n; i++) {
      if (!A[i] || A[i].length !== m) throw new Error('epoch ' + i + ' holds ' + (A[i] ? A[i].length : 0) + ' inputs, ' + m + ' expected');
      for (let j = 0; j < m; j++) d[i * m + j] = A[i][j];
    }
    return { n: n, m: m, d: d };
  }

  /* THE PREPARED INPUTS of the fit: 36 raw columns in, the 38 of `prepare` out. */
  function prepare(F) {
    /* BOTH steps of the formula's own path, and in its order: `rows` widens a 35-column night
       with `time_of_night`, then `prepare` adds `miss` and `present` and clips. The fit
       standardises after exactly this, so a copy of either step here could drift from it. */
    const S = _need('the prepared inputs');
    if (typeof S.rows !== 'function') {
      throw new Error('eegdex-stage-net.js needs EEGSTAGE.rows, and the module in this realm does not export it');
    }
    return S.prepare(S.rows(F));
  }

  /* THE POSTERIOR from the PREPARED inputs — 38 columns per epoch, the level the committed known
     answer sits at. `evaluate` is the same step from the 36 raw columns. */
  function runPrepared(model, A) {
    const H = _check(model);
    const R = _rows(A);
    const n = R.n;
    if (R.m !== NIN) throw new Error('the prepared inputs hold ' + R.m + ' columns, ' + NIN + ' expected');
    const mu = model.mu;
    const sd = model.sd;
    /* §∅ THE COVERAGE OF EACH POSTERIOR, READ FROM THE DESIGN'S OWN RECORD OF ABSENCE (residue
       `2026-12-06-eegdex-net-posterior-carries-no-coverage-count`, Shrike 375 A1). This file CANNOT
       count absence from the values it was handed: `prepare` clips an absent input to 0, and 0 is a
       legal standardised value, so a value-keyed count here would read every measured zero as
       absent. The `miss` column IS the record — `prepare` writes `nan / NDESIGN` into it from the
       raw row, before the clip erased the evidence — so the count below inverts that share and
       invents nothing.
       The share is stored through `Float32Array`, so it is read back with a round rather than a
       truncation; over 0 to 36 absent of 36 the round recovers the integer exactly.
       An unreadable share reports `null` and never 0: a caller may hand `runPrepared` a matrix this
       file did not prepare, and a NaN there is an unknown coverage rather than full coverage. The
       posterior of that epoch is NaN too, and this field says so instead of claiming 36 measured.
       THE DENOMINATOR IS THE SAME 36 the epoch record counts (`eegdex-stage-model.js`:
       `nInputs = rows[0].length` after `rows` widens the night with `time_of_night`), so the two
       numbers are comparable. ONE DIVERGENCE IS REAL AND IT IS THE FIT'S: the epoch record counts
       FINITENESS, so an infinite input reads absent there, while `prepare` counts NaN alone and an
       infinite input reads measured here, because the posterior must reproduce the fit's own
       numbers. On a night of finite values and nulls — every real night — the two counts agree. A
       reader who finds them one apart is holding an infinity, not a defect. */
    const cov = [];
    const X = new Float64Array(n * NIN);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < NIN; j++) {
        if (!(sd[j] > 0)) throw new Error('the model file gives sd ' + sd[j] + ' for input ' + j);
        X[i * NIN + j] = (R.d[i * R.m + j] - mu[j]) / sd[j];
      }
      const share = R.d[i * R.m + IMISS];
      const sub = Number.isFinite(share) ? Math.round(share * NDESIGN) : null;
      cov.push({
        nAll: NDESIGN,
        nSubstituted: sub,
        nMeasured: sub === null ? null : NDESIGN - sub
      });
    }
    const m = 2 * H;
    const cat = new Float64Array(n * m);
    const acc = new Float64Array(n * NCLASS);
    for (const net of model.nets) {
      const Wf = _t(net, 'g.weight_ih_l0', GATES * H, NIN);
      const Uf = _t(net, 'g.weight_hh_l0', GATES * H, H);
      const bf = _t(net, 'g.bias_ih_l0', GATES * H);
      const cf = _t(net, 'g.bias_hh_l0', GATES * H);
      const Wb = _t(net, 'g.weight_ih_l0_reverse', GATES * H, NIN);
      const Ub = _t(net, 'g.weight_hh_l0_reverse', GATES * H, H);
      const bb = _t(net, 'g.bias_ih_l0_reverse', GATES * H);
      const cb = _t(net, 'g.bias_hh_l0_reverse', GATES * H);
      const Wo = _t(net, 'o.weight', NCLASS, m);
      const bo = _t(net, 'o.bias', NCLASS);
      cat.fill(0);
      _dir(X, n, Wf, Uf, bf, cf, H, false, cat, 0, m);
      _dir(X, n, Wb, Ub, bb, cb, H, true, cat, H, m);
      for (let i = 0; i < n; i++) {
        const z = new Float64Array(NCLASS);
        for (let k = 0; k < NCLASS; k++) {
          let a = bo[k];
          const off = k * m;
          for (let j = 0; j < m; j++) a += Wo[off + j] * cat[i * m + j];
          z[k] = a;
        }
        _softmaxRow(z);
        for (let k = 0; k < NCLASS; k++) acc[i * NCLASS + k] += z[k];
      }
    }
    const nNets = model.nets.length;
    const out = [];
    for (let i = 0; i < n; i++) {
      const r = [];
      for (let k = 0; k < NCLASS; k++) r.push(acc[i * NCLASS + k] / nNets);
      out.push(r);
    }
    return { classes: model.classes.slice(), id: model.id, posterior: out, nets: nNets, coverage: cov };
  }

  /* THE POSTERIOR from the 36 RAW columns, in the order `model.inputs.names` gives followed by
     `time_of_night`. The order is the model file's and never guessed: a reordered column still
     yields four finite probabilities, so the test holds the feature block's own names against the
     model file's rather than trusting this comment. */
  function evaluate(model, F) {
    _check(model);
    return runPrepared(model, prepare(F));
  }

  /* THE REFUSAL IS THE FORMULA'S, delegated and not restated (§∅, board #8464 rule 1): one node,
     one threshold. It reads the posterior this file computed and never the formula's. */
  function stages(model, F, post) {
    _check(model);
    const S = _need('the refusal rule');
    return S.stages(model, F, post || evaluate(model, F));
  }

  root.EEGNET = {
    SCHEMA: SCHEMA,
    NIN: NIN,
    prepare: prepare,
    runPrepared: runPrepared,
    evaluate: evaluate,
    stages: stages,
    readsWholeNight: readsWholeNight
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
