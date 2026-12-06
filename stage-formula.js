/*
 * stage-formula.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * The engine of a stage-formula model file. `window.DexStageFormula`.
 *
 * Brief: `briefs/ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md`.
 *
 * ── THE NUMBERS ARE DATA, THE CODE IS NOT ────────────────────────────────────
 * A model file of schema `tepna.stage-formula/1` names its input blocks, its
 * design blocks and its passes. This file holds the kinds; it holds no
 * coefficient and it names no node. So a model fitted on another signal is a
 * NEW FILE and no new code, which the oximetry line of the same schema then
 * needs no code for.
 *
 * ── WHY THIS FILE CARRIES NO NODE NAME ──────────────────────────────────────
 * `eegdex-stage-model.js` is the first evaluator of this schema, and it holds
 * four design kinds shaped around 35 EEG inputs. The ECG model uses none of
 * them. It needs the block-driven `prepare` that Kestrel ruled on (board
 * #10180 item 2), one new design kind (`inputs`), and two parts of the EEG
 * file unchanged (`pfeat55`, `softmax`). It later added a second PASS kind,
 * `lowrank-softmax`, which the ECG line's adopted file asks of its first pass
 * and no EEG file asks of any pass.
 *
 * So the generic parts live here, under a name that no node owns. The EEG
 * evaluator held its own copies of all three until 2026-11-30, when the
 * delegation unit (board decision #10200) landed: `eegdex-stage-model.js` now
 * calls `prepare`, `pfeat55` and `softmax` here and keeps only its four EEG
 * design kinds and its own refusal rule. So THERE IS ONE COPY OF EACH, and
 * `tests/dex-tests.js` asserts that: the EEG module's `pfeat55` and `softmax`
 * ARE these functions, and its `prepare` is the thin block-fixing wrapper.
 *
 * ⚠ TWO NODES NOW READ THESE THREE FUNCTIONS, so a change to any of them moves
 * the `manifestHash` AND the `computeHash` of every bundle that carries this
 * file, and every corpus-backed fixture of each owes re-verification in the
 * same diff. Both model lines are also pinned by their own committed vector,
 * so a change in arithmetic reds those vectors first.
 *
 * ── THE NUMBER TYPES ARE PART OF THE CONTRACT ────────────────────────────────
 * The prepared inputs and every design column round to 32-BIT floats, and the
 * product with the coefficients and the softmax run in 64-BIT. A port that
 * stays in 64-bit throughout disagrees with the fit's own results, so the
 * `Float32Array` of each block is load-bearing and never an optimisation. The
 * first-pass posterior rounds to 32-bit before `pfeat55` reads it. The
 * standardised `z` of a `lowrank-softmax` pass is NOT a design column: it is
 * derived inside the pass and stays 64-bit, as the reference does.
 *
 * THE FIT IS NOT IN THIS REPOSITORY, so this file carries no `@port-from`
 * declaration and `tools/port-parity.mjs` reads nothing about it. The pin is
 * the committed vector, which compares the two sides' NUMBERS rather than
 * noticing that a source file moved. The reference the port was read from is
 * `ref/ecg_stage_ref.py` of the hand-off, 72 lines of numpy.
 *
 * ── ABSENCE (§∅) ─────────────────────────────────────────────────────────────
 * The formula tolerates a gap BY DESIGN: `prepare` puts a 0 in the place of
 * every absent input, and it carries the missing share as a column and one
 * presence flag per block. That keeps the arithmetic finite, and it is exactly
 * the substitution §∅ forbids a SURFACE to make. So a posterior is not a
 * stage: `stages` refuses an epoch and a night by the caller's own rule, and it
 * answers `{ stage: null, reason }` — never a stage computed over nothing.
 *
 * The refusal rule is the NODE's policy and not a fact of the fit, so it
 * arrives as an argument. For the ECG line Kestrel ruled (board #10180 item 1)
 * an epoch `null` with reason `ecg-unmeasured` at half or more of its 155
 * `ecg.` columns unmeasured, a night `null` with reason `no-beat-block` when
 * the beat block is unmeasured throughout, and an absent effort block KEEPS
 * the stages — reduced coverage annotates, a discontinuity refuses. The node
 * passes those values; this file holds none of them.
 */
(function (root) {
  'use strict';

  const SCHEMA = 'tepna.stage-formula/1';
  const f32 = Math.fround;

  /* THE DEFAULT IS THE EEG FILE'S FIXED BLOCK (Kestrel, board #10180 item 2): a model file
     with no `inputs.blocks` keeps one block of 35, which is what kept the EEG file and its
     fixtures byte-identical when `eegdex-stage-model.js` delegated here on 2026-11-30. That
     file asserts this shape on every call, so a change here reds it rather than moving an
     EEG posterior in silence. */
  const DEFAULT_BLOCKS = [{ prefix: 'eeg.', first: 0, count: 35 }];

  /* THE REACH OF A SECOND PASS, AS A PROPERTY OF THE SCHEMA AND NOT OF ONE FILE. `pfeat55` reads a
     window of the first-pass posterior, and 160 epochs is the furthest epoch any of its 55 columns
     looks. A caller holding fewer epochs than this cannot score a two-pass model at all, so the
     number belongs to the engine that defines `pfeat55` and every node reads it from here. */
  const SECOND_PASS_REACH = 160;

  /* Whether a model file scores a pass that reads the first pass's posterior. A one-pass file has no
     reach, so a short import still scores with it. */
  function hasSecondPass(model) {
    const passes = (model && model.passes) || [];
    for (const p of passes) if (p && p.posterior_columns) return true;
    return false;
  }

  function mat(n, m, single) {
    return { n: n, m: m, d: single ? new Float32Array(n * m) : new Float64Array(n * m) };
  }

  /* THE NIGHT ARRIVES IN EITHER SHAPE, so a caller holding the packed output of a feature
     module does not write a conversion of its own: an array of per-epoch arrays (what a
     committed vector holds), or `{ X, k }` with one Float32Array of n * k. `null`,
     `undefined` and NaN all read as not measured. */
  function _rows(F, kWant) {
    let rows;
    if (F && !Array.isArray(F) && F.X && F.k) {
      const k = F.k;
      const n = F.X.length / k;
      if (!Number.isInteger(n)) throw new Error('the packed night holds ' + F.X.length + ' values, not a multiple of ' + k);
      rows = [];
      for (let i = 0; i < n; i++) rows.push(F.X.subarray ? F.X.subarray(i * k, (i + 1) * k) : F.X.slice(i * k, (i + 1) * k));
    } else {
      if (!Array.isArray(F) || !F.length) throw new Error('the night holds no epoch');
      rows = F;
    }
    const w = rows[0].length;
    for (const r of rows) {
      if (r.length !== w) throw new Error('the epochs of the night hold different widths: ' + w + ' and ' + r.length);
    }
    if (kWant != null && w !== kWant) {
      throw new Error('an epoch holds ' + w + ' values and the model file names ' + kWant + ' inputs');
    }
    return rows;
  }

  // -- the prepared inputs -----------------------------------------------------

  /* n x k with absences in, n x (k + 1 + blocks.length) of 32-bit floats out:
     every value rounds to 32-bit, an absent or infinite value reads 0, the rest cut to
     [-8, 8]; then `miss` = the share of the epoch's k values that are NOT MEASURED; then one
     presence flag per block, in the file's own order, 1 when ANY value of that block is
     measured ANYWHERE in the night. An infinity is measured — it reads 0 in the design and it
     does NOT raise `miss`, which is the reference's own split (`np.isnan`, not `isfinite`). */
  function prepare(F, blocks) {
    const bl = blocks && blocks.length ? blocks : DEFAULT_BLOCKS;
    const rows = _rows(F, null);
    const n = rows.length;
    const k = rows[0].length;
    const pres = new Float32Array(bl.length);
    for (let b = 0; b < bl.length; b++) {
      const lo = bl[b].first;
      const hi = lo + bl[b].count;
      if (lo < 0 || hi > k) throw new Error('block ' + b + ' spans ' + lo + ' to ' + hi + ', and the night is ' + k + ' wide');
      let any = 0;
      for (let i = 0; i < n && !any; i++) {
        const row = rows[i];
        for (let j = lo; j < hi; j++) {
          const v = row[j];
          if (v !== null && v !== undefined && !Number.isNaN(f32(v))) {
            any = 1;
            break;
          }
        }
      }
      pres[b] = any;
    }
    const A = mat(n, k + 1 + bl.length, true);
    for (let i = 0; i < n; i++) {
      const row = rows[i];
      const o = i * A.m;
      let nan = 0;
      for (let j = 0; j < k; j++) {
        const raw = row[j];
        const v = raw === null || raw === undefined ? NaN : f32(raw);
        if (Number.isNaN(v)) nan++;
        let x = Number.isFinite(v) ? v : 0;
        if (x > 8) x = 8;
        else if (x < -8) x = -8;
        A.d[o + j] = x;
      }
      A.d[o + k] = f32(nan / k);
      for (let b = 0; b < bl.length; b++) A.d[o + k + 1 + b] = pres[b];
    }
    return A;
  }

  // -- the design blocks -------------------------------------------------------

  /* THE ONE KIND THIS FILE HOLDS: `inputs` hands the prepared columns through unchanged.
     It is a kind and not an absence of one — a model file says which design it was fitted
     on, and a file naming a kind this code does not hold must throw rather than guess. */
  function inputsBlock(A) {
    return A;
  }

  // -- the posterior columns ---------------------------------------------------

  /* 55 columns from a posterior over the whole night: p at lags -2 to +2 with the edge epoch
     repeated; the mean of p over +-5 and over +-10 epochs, cut at the ends; the mean over the
     40, 80 and 160 epochs BEFORE, this epoch left out, and p itself when there is no epoch
     before; the same after; then three columns of minutes since the last epoch whose largest
     class is deep, REM or wake, this epoch included, capped at 120, counted from 0.5 when no
     such epoch has come yet. The posterior ROUNDS TO 32-BIT first, and the sums run in
     64-bit. */
  function pfeat55(p) {
    const n = p.n;
    const q = new Float64Array(n * 4);
    for (let i = 0; i < n * 4; i++) q[i] = f32(p.d[i]);
    const c = new Float64Array((n + 1) * 4);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < 4; j++) c[(i + 1) * 4 + j] = c[i * 4 + j] + q[i * 4 + j];
    }
    const a = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      let k = 0;
      for (let j = 1; j < 4; j++) if (q[i * 4 + j] > q[i * 4 + k]) k = j;
      a[i] = k;
    }
    const ms = new Float64Array(n * 3);
    const order = [2, 3, 0];
    for (let col = 0; col < 3; col++) {
      let last = -1;
      for (let i = 0; i < n; i++) {
        if (a[i] === order[col]) last = i;
        const gap = last >= 0 ? i - last : i + 1;
        ms[i * 3 + col] = Math.min(gap * 0.5, 120);
      }
    }
    const O = mat(n, 55, true);
    const cl = (i) => (i < 0 ? 0 : i > n - 1 ? n - 1 : i);
    for (let i = 0; i < n; i++) {
      let o = i * 55;
      for (const k of [-2, -1, 0, 1, 2]) {
        const r = cl(i + k);
        for (let j = 0; j < 4; j++) O.d[o++] = q[r * 4 + j];
      }
      for (const h of [5, 10]) {
        const lo = Math.max(i - h, 0);
        const hi = Math.min(i + h + 1, n);
        const k = hi - lo;
        for (let j = 0; j < 4; j++) O.d[o++] = (c[hi * 4 + j] - c[lo * 4 + j]) / k;
      }
      for (const w of [40, 80, 160]) {
        const lo = Math.max(i - w, 0);
        const k = i - lo;
        for (let j = 0; j < 4; j++) O.d[o++] = k > 0 ? (c[i * 4 + j] - c[lo * 4 + j]) / k : q[i * 4 + j];
      }
      for (const w of [40, 80, 160]) {
        const hi = Math.min(i + w, n - 1);
        const k = hi - i;
        for (let j = 0; j < 4; j++) O.d[o++] = k > 0 ? (c[(hi + 1) * 4 + j] - c[(i + 1) * 4 + j]) / k : q[i * 4 + j];
      }
      for (let j = 0; j < 3; j++) O.d[o++] = ms[i * 3 + j];
    }
    return O;
  }

  // -- the passes --------------------------------------------------------------

  function hcat(parts) {
    const n = parts[0].n;
    let m = 0;
    for (const P of parts) {
      if (P.n !== n) throw new Error('a design block has ' + P.n + ' epochs, not ' + n);
      m += P.m;
    }
    const O = mat(n, m, true);
    for (let i = 0; i < n; i++) {
      let o = i * m;
      for (const P of parts) {
        const b = i * P.m;
        for (let j = 0; j < P.m; j++) O.d[o + j] = P.d[b + j];
        o += P.m;
      }
    }
    return O;
  }

  function _affine(cols, W, b) {
    const n = cols.n;
    const k = b.length;
    const O = mat(n, k, false);
    if (W.length !== cols.m) throw new Error('the coefficient block has ' + W.length + ' rows, not ' + cols.m);
    for (let i = 0; i < n; i++) {
      const base = i * cols.m;
      for (let j = 0; j < k; j++) O.d[i * k + j] = b[j];
      for (let col = 0; col < cols.m; col++) {
        const x = cols.d[base + col];
        if (x === 0) continue;
        const Wr = W[col];
        for (let j = 0; j < k; j++) O.d[i * k + j] += x * Wr[j];
      }
    }
    return O;
  }

  /* THE SECOND PASS KIND: `lowrank-softmax`, the logit of the `softmax` kind plus a rank-R
     quadratic term, over columns the pass standardises itself.

       z[j]     = (columns[j] - mean[j]) / spread[j]
       logit[k] = z . W[:, k] + b[k] + sum over r of signs[r] * (z . V[k][r])^2

     `mean` and `spread` hold one value per design column, `V` is classes x rank x columns and
     `signs` holds one +1 or -1 per rank. THE `softmax` KIND HAS NEITHER STEP, so a file of that
     kind carries none of these five fields and this function never runs over it.

     ⚠ `z` IS 64-BIT AND STAYS 64-BIT. The design columns round to 32-bit before they arrive, as
     the number-type contract above says, and the standardising, the inner products and the
     squares all run in 64-bit from there — the reference does the same, and a 32-bit `z` moves
     the posterior far past the hand-off's 1e-6.

     EVERY SHAPE IS CHECKED AGAINST THE DESIGN AND AGAINST THE CLASSES, because a V block one
     class short or one column short still answers four numbers for every epoch and still stages
     a night. `rank` is the file's own statement of R, so it must agree with `signs`. */
  function _lowrankLogit(cols, ps) {
    const n = cols.n;
    const m = cols.m;
    const K = ps.b.length;
    const mean = ps.mean;
    const spread = ps.spread;
    const signs = ps.signs;
    const V = ps.V;
    if (!mean || mean.length !== m) throw new Error('the pass holds ' + (mean ? mean.length : 0) + ' column means, not ' + m);
    if (!spread || spread.length !== m) throw new Error('the pass holds ' + (spread ? spread.length : 0) + ' column spreads, not ' + m);
    if (!signs || !signs.length) throw new Error('the low-rank pass names no signs, so it states no rank');
    const R = signs.length;
    if (ps.rank != null && ps.rank !== R) throw new Error('the pass names rank ' + ps.rank + ' and holds ' + R + ' signs');
    if (!V || V.length !== K) throw new Error('the low-rank block holds ' + (V ? V.length : 0) + ' classes, not ' + K);

    const Z = mat(n, m, false);
    for (let i = 0; i < n; i++) {
      const o = i * m;
      for (let j = 0; j < m; j++) Z.d[o + j] = (cols.d[o + j] - mean[j]) / spread[j];
    }
    const O = _affine(Z, ps.W, ps.b);
    for (let k = 0; k < K; k++) {
      const Vk = V[k];
      if (!Vk || Vk.length !== R) throw new Error('the low-rank block of a class holds ' + (Vk ? Vk.length : 0) + ' rows, not the rank ' + R);
      for (let r = 0; r < R; r++) {
        const v = Vk[r];
        if (!v || v.length !== m) throw new Error('a low-rank row holds ' + (v ? v.length : 0) + ' values, not ' + m);
        const s = signs[r];
        for (let i = 0; i < n; i++) {
          const o = i * m;
          let q = 0;
          for (let j = 0; j < m; j++) q += Z.d[o + j] * v[j];
          O.d[i * K + k] += s * q * q;
        }
      }
    }
    return O;
  }

  function softmax(Z) {
    const n = Z.n;
    const k = Z.m;
    const O = mat(n, k, false);
    for (let i = 0; i < n; i++) {
      let mx = -Infinity;
      for (let j = 0; j < k; j++) if (Z.d[i * k + j] > mx) mx = Z.d[i * k + j];
      let s = 0;
      for (let j = 0; j < k; j++) {
        const e = Math.exp(Z.d[i * k + j] - mx);
        O.d[i * k + j] = e;
        s += e;
      }
      for (let j = 0; j < k; j++) O.d[i * k + j] /= s;
    }
    return O;
  }

  // -- the evaluator ------------------------------------------------------------

  /* The posterior of every epoch, in the order of the file's `classes`. It answers a number
     for every epoch BY DESIGN, because `prepare` carries the absence as columns — so this is
     not the surface's answer. `stages` below turns it into stages and refusals. */
  function evaluate(model, F) {
    if (!model || model.schema !== SCHEMA) {
      throw new Error('the model file reads schema ' + (model && model.schema) + ', not ' + SCHEMA);
    }
    const names = model.inputs && model.inputs.names;
    if (!names || !names.length) throw new Error('the model file names no inputs');
    const rows = _rows(F, names.length);
    const X = mapDesign(model, prepare(rows, model.inputs.blocks));
    let p = null;
    for (const ps of model.passes) {
      if (ps.posterior_columns && ps.posterior_columns !== 'pfeat55') {
        throw new Error('unknown posterior columns ' + ps.posterior_columns);
      }
      const cols = ps.posterior_columns ? hcat([X, pfeat55(p)]) : X;
      if (cols.m !== ps.columns.length) {
        throw new Error('a pass names ' + ps.columns.length + ' columns and the design gives ' + cols.m);
      }
      if (ps.kind === 'lowrank-softmax') p = softmax(_lowrankLogit(cols, ps));
      else if (ps.kind === 'softmax') p = softmax(_affine(cols, ps.W, ps.b));
      else throw new Error('unknown pass kind ' + ps.kind);
    }
    if (!p) throw new Error('the model file holds no pass');
    const out = [];
    for (let i = 0; i < p.n; i++) {
      const row = [];
      for (let j = 0; j < p.m; j++) row.push(p.d[i * p.m + j]);
      out.push(row);
    }
    return { id: model.id, classes: (model.classes || []).slice(), posterior: out };
  }

  function mapDesign(model, A) {
    const parts = (model.design || []).map((blk) => {
      if (blk === 'inputs') return inputsBlock(A);
      throw new Error('unknown design block ' + blk);
    });
    if (!parts.length) throw new Error('the model file names no design block');
    return parts.length === 1 ? parts[0] : hcat(parts);
  }

  // -- the stages, and the refusals ---------------------------------------------

  /* THE POLICY ARRIVES FROM THE NODE, because which block makes a night unreadable is a fact
     about the device and not about the fit:
       opts.epoch = { prefix, threshold, reason }   one block, a share of its columns
       opts.night = [{ prefix, reason }, …]         each block that the night cannot lack
     A prefix names a block of the model file's `inputs.blocks`. An absent policy refuses
     nothing, and that is the caller's declaration, never this file's default. */
  function stages(model, F, opts) {
    const p = evaluate(model, F);
    const o = opts || {};
    const blocks = (model.inputs.blocks && model.inputs.blocks.length ? model.inputs.blocks : DEFAULT_BLOCKS).slice();
    const byPrefix = {};
    for (const b of blocks) byPrefix[b.prefix] = b;
    const rows = _rows(F, model.inputs.names.length);
    const n = rows.length;

    let nightReason = null;
    for (const req of o.night || []) {
      const b = byPrefix[req.prefix];
      if (!b) throw new Error('the model file holds no input block with prefix ' + req.prefix);
      let any = false;
      for (let i = 0; i < n && !any; i++) {
        for (let j = b.first; j < b.first + b.count; j++) if (_measured(rows[i][j])) any = true;
      }
      if (!any) {
        nightReason = req.reason;
        break;
      }
    }

    const eb = o.epoch ? byPrefix[o.epoch.prefix] : null;
    if (o.epoch && !eb) throw new Error('the model file holds no input block with prefix ' + o.epoch.prefix);
    /* THE WHOLE ROW IS THE SUBSTITUTION POPULATION (residue
       `2026-12-06-stage-formula-prepare-writes-zero-for-an-absent-input`). `prepare` writes 0 in the
       place of every absent input before the network, and it hands the SHARE to the network in the
       `miss` column. The network therefore sees the substitution and, until now, no reader of the
       posterior did. `nSubstituted` is that count per epoch over all `nAll` inputs the model names,
       so a reader of one stage can ask how much of the epoch the answer rests on, whatever the
       node's own epoch rule covers. An infinity is MEASURED here, exactly as `prepare` has it
       (`np.isnan`, never `isfinite`), so the two counts cannot disagree. */
    const nAll = model.inputs.names.length;
    const epochs = [];
    let scored = 0;
    for (let i = 0; i < n; i++) {
      /* §∅ — A RULE THAT COVERS NOTHING COUNTS NOTHING. With no epoch rule handed in, there is no
         ruled block, so `nMeasured` and `nInputs` were a pair of zeros that read as "0 of 0
         measured" — a population nothing took. EEGDex's formula path calls this function with no
         policy (`eegdex-dsp.js`), so that pair shipped on every epoch of every EEGDex night. Both
         are `null` now, and `nSubstituted` beside them is the count that always exists. */
      let nMeasured = eb ? 0 : null;
      const nInputs = eb ? eb.count : null;
      if (eb) {
        for (let j = eb.first; j < eb.first + eb.count; j++) if (_measured(rows[i][j])) nMeasured++;
      }
      let nSubstituted = 0;
      for (let j = 0; j < nAll; j++) if (!_measured(rows[i][j])) nSubstituted++;
      const pop = { nMeasured: nMeasured, nInputs: nInputs, nSubstituted: nSubstituted, nAll: nAll };
      let reason = nightReason;
      if (!reason && eb && nMeasured <= nInputs * (1 - o.epoch.threshold)) reason = o.epoch.reason;
      if (reason) {
        epochs.push({ stage: null, reason: reason, ...pop, posterior: null });
        continue;
      }
      const row = p.posterior[i];
      let k = 0;
      for (let j = 1; j < row.length; j++) if (row[j] > row[k]) k = j;
      scored++;
      epochs.push({ stage: p.classes[k], reason: null, ...pop, posterior: row });
    }
    return { id: p.id, classes: p.classes.slice(), epochs: epochs, scored: scored, refused: n - scored };
  }

  function _measured(v) {
    return v !== null && v !== undefined && !Number.isNaN(f32(v));
  }

  root.DexStageFormula = {
    SCHEMA: SCHEMA,
    DEFAULT_BLOCKS: DEFAULT_BLOCKS,
    SECOND_PASS_REACH: SECOND_PASS_REACH,
    hasSecondPass: hasSecondPass,
    prepare: prepare,
    inputsBlock: inputsBlock,
    pfeat55: pfeat55,
    softmax: softmax,
    hcat: hcat,
    evaluate: evaluate,
    stages: stages
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
