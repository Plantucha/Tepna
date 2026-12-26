/*
 * stage-formula.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * The generic parts of a stage-formula model. `window.DexStageFormula`.
 *
 * Brief: `briefs/ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md`.
 *
 * ── WHAT THIS FILE HOLDS ─────────────────────────────────────────────────────
 * `prepare`, `pfeat55` and `softmax`. `eegdex-stage-model.js` calls them and
 * holds no copy. No node owns this file, so it names no node.
 *
 * ── WHAT LEFT, AND WHY ───────────────────────────────────────────────────────
 * `evaluate` and `stages` scored a night from a model file of schema
 * `tepna.stage-formula/1`. The fitted formula left the pages on 2026-12-10, and
 * nothing called the two functions after that. They gave a stage to each epoch
 * when a weight was text or `null`, when a row was short, or when the policy had
 * no threshold (residue
 * `2026-12-25-the-stage-formula-engine-scores-a-night-from-a-bad-model-file`).
 * They left on 2026-12-26 with the helpers that only they used. A change that
 * brings an evaluator back owes a check of the model file and of the policy
 * before the first pass.
 *
 * ⚠ A change here moves the `manifestHash` AND the `computeHash` of each bundle
 * that carries this file. Each corpus-backed fixture of that bundle then owes
 * re-verification.
 *
 * ── THE NUMBER TYPES ARE PART OF THE CONTRACT ────────────────────────────────
 * The prepared inputs round to 32-BIT floats, and the softmax runs in 64-BIT.
 * The `Float32Array` is thus load-bearing and never an optimisation. A posterior
 * rounds to 32-bit before `pfeat55` reads it.
 *
 * THE FIT IS NOT IN THIS REPOSITORY, so this file carries no `@port-from`
 * declaration and `tools/port-parity.mjs` reads nothing about it.
 *
 * ── ABSENCE (§∅) ─────────────────────────────────────────────────────────────
 * `prepare` puts a 0 in the place of every absent input. It carries the missing
 * share as a column and one presence flag per block. That is the substitution
 * §∅ forbids a SURFACE to make, so the caller must refuse by its own rule
 * before it shows a stage.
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

  function mat(n, m, single) {
    return { n: n, m: m, d: single ? new Float32Array(n * m) : new Float64Array(n * m) };
  }

  /* THE NIGHT ARRIVES IN EITHER SHAPE, so a caller holding the packed output of a feature
     module does not write a conversion of its own: an array of per-epoch arrays (what a
     committed vector holds), or `{ X, k }` with one Float32Array of n * k. `null`,
     `undefined` and NaN all read as not measured. */
  function _rows(F) {
    let rows;
    if (F && !Array.isArray(F) && F.X && F.k) {
      const k = F.k;
      const n = F.X.length / k;
      if (!Number.isInteger(n)) throw new Error('the packed night holds ' + F.X.length + ' values, not a multiple of ' + k);
      rows = [];
      for (let i = 0; i < n; i++) rows.push(F.X.subarray ? F.X.subarray(i * k, (i + 1) * k) : F.X.slice(i * k, (i + 1) * k));
    } else {
      if (!Array.isArray(F)) throw new Error('the night holds no epoch');
      rows = F;
    }
    if (!rows.length) throw new Error('the night holds no epoch');
    const w = rows[0].length;
    for (const r of rows) {
      if (r.length !== w) throw new Error('the epochs of the night hold different widths: ' + w + ' and ' + r.length);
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
    const rows = _rows(F);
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

  // -- the softmax -------------------------------------------------------------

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

  root.DexStageFormula = {
    SCHEMA: SCHEMA,
    DEFAULT_BLOCKS: DEFAULT_BLOCKS,
    prepare: prepare,
    pfeat55: pfeat55,
    softmax: softmax
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
