/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ════════════════════════════════════════════════════════════════════════
 * seqnet-infer.mjs — run the stage-lab control net (seqnet.py's TCN + biGRU + Viterbi) in plain JS with no runtime library, so a trained stager can ship inside a bundled offline Tepna instrument.
 *
 * The architecture: 1×1 stem → six residual dilated-conv blocks → bidirectional GRU → linear → softmax →
 * HMM Viterbi (ARCHITECTURE-PRINCIPLES §0: browser-native, no install, no network).
 *
 * Weights come from `seqnet_export.py` as `tepna-seqnet/1` JSON: PyTorch state_dict names, shapes
 * and flat float32 data. Layouts here are [T][C] row-major Float32Arrays; PyTorch's are [B][C][T]
 * for convs and [B][T][C] for the GRU — the transposes are folded into the index arithmetic.
 *
 * PyTorch semantics reproduced exactly (the parity test holds the port to 1e-4 on golden vectors):
 *   Conv1d k=5 dilation d padding 2d ('same' length), GroupNorm(8, 64) over (channels-in-group × T)
 *   with eps 1e-5, exact (erf) GELU, GRU gate order (r, z, n) with n = tanh(W_in x + b_in + r ⊙ (W_hn h + b_hn)),
 *   h' = (1 − z) ⊙ n + z ⊙ h; the backward direction runs the sequence reversed and is concatenated after
 *   the forward half. Dropout is identity (eval mode).
 *
 * THREE REFUSALS (reviewer item 685). `loadWeights` refuses a file that is not `tepna-seqnet/1`, a layer
 * whose data does not fill its shape, and a value that is not a finite number: a JSON `null` loaded as 0
 * before. `seqnetForward` refuses an input value and a posterior that is not a finite number, and names
 * the epoch. `viterbi` refuses a posterior that is not a probability: its search starts at class 0, so a
 * NaN row gave class 0 (wake) for every epoch of the night.
 */

/** Exact erf (W. J. Cody's rational approximation, |err| < 1e-15), so GELU matches torch's erf GELU. */
function erf(x) {
  const ax = Math.abs(x);
  let r;
  if (ax < 0.5) {
    const t = x * x;
    const p = [3.1611237438705656, 1.13864154151050156e2, 3.77485237685302021e2, 3.20937758913846947e3, 1.85777706184603153e-1];
    const q = [2.36012909523441209e1, 2.44024637934444173e2, 1.28261652607737228e3, 2.84423683343917062e3];
    let xn = p[4] * t,
      xd = t;
    for (let i = 0; i < 3; i++) {
      xn = (xn + p[i]) * t;
      xd = (xd + q[i]) * t;
    }
    return (x * (xn + p[3])) / (xd + q[3]);
  }
  if (ax <= 4) {
    const p = [
      5.64188496988670089e-1, 8.88314979438837594, 6.61191906371416295e1, 2.98635138197400131e2, 8.8195222124176909e2, 1.71204761263407058e3, 2.05107837782607147e3, 1.23033935479799725e3,
      2.15311535474403846e-8
    ];
    const q = [1.57449261107098347e1, 1.17693950891312499e2, 5.37181101862009858e2, 1.62138957456669019e3, 3.29079923573345963e3, 4.36261909014324716e3, 3.43936767414372164e3, 1.23033935480374942e3];
    let xn = p[8] * ax,
      xd = ax;
    for (let i = 0; i < 7; i++) {
      xn = (xn + p[i]) * ax;
      xd = (xd + q[i]) * ax;
    }
    r = (xn + p[7]) / (xd + q[7]);
    const xsq = Math.trunc(ax * 16) / 16,
      del = (ax - xsq) * (ax + xsq);
    r = 1 - Math.exp(-xsq * xsq) * Math.exp(-del) * r;
  } else {
    const p = [3.05326634961232344e-1, 3.60344899949804439e-1, 1.25781726111229246e-1, 1.60837851487422766e-2, 6.58749161529837803e-4, 1.63153871373020978e-2];
    const q = [2.56852019228982242, 1.87295284992346725, 5.27905102951428412e-1, 6.05183413124413191e-2, 2.33520497626869185e-3];
    const t = 1 / (ax * ax);
    let xn = p[5] * t,
      xd = t;
    for (let i = 0; i < 4; i++) {
      xn = (xn + p[i]) * t;
      xd = (xd + q[i]) * t;
    }
    r = (t * (xn + p[4])) / (xd + q[4]);
    r = (0.5641895835477563 - r) / ax;
    const xsq = Math.trunc(ax * 16) / 16,
      del = (ax - xsq) * (ax + xsq);
    r = 1 - Math.exp(-xsq * xsq) * Math.exp(-del) * r;
  }
  return x < 0 ? -r : r;
}
const gelu = (x) => 0.5 * x * (1 + erf(x / Math.SQRT2));
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

/** The value count that a layer's shape asks for. A shape that is not a list of whole positive sizes is a refusal. */
function shapeCount(shape, where) {
  if (!Array.isArray(shape)) throw new Error(`${where} has no shape list`);
  let count = 1;
  for (const d of shape) {
    if (!Number.isInteger(d) || d < 1) throw new Error(`${where} has the size ${d} in its shape, which is not a whole positive number`);
    count *= d;
  }
  return count;
}

/**
 * Parse the exported `tepna-seqnet/1` JSON into typed arrays keyed by state_dict name. The checks are
 * those of `loadMembers`: the format, the data length against the shape, and each value. The value is
 * read BEFORE the float32 cast (a `null` casts to 0) and after it (1e39 casts to Infinity).
 */
function loadWeights(json) {
  if (!json || json.format !== 'tepna-seqnet/1') throw new Error('not a tepna-seqnet/1 file');
  const layers = json.layers && typeof json.layers === 'object' ? Object.entries(json.layers) : [];
  if (!layers.length) throw new Error('the weights file holds no layers');
  const w = {};
  for (const [name, layer] of layers) {
    const shape = layer && layer.shape;
    const count = shapeCount(shape, `layer ${name}`);
    const src = layer.data;
    if (!Array.isArray(src) || src.length !== count) throw new Error(`layer ${name} holds ${Array.isArray(src) ? src.length : 'no'} values, and its shape asks for ${count}`);
    const data = Float32Array.from(src);
    for (let i = 0; i < count; i++) if (typeof src[i] !== 'number' || !Number.isFinite(data[i])) throw new Error(`layer ${name} holds a value that is not a finite number at ${i}`);
    w[name] = { shape, data };
  }
  return { arch: json.arch, meta: json.meta, w };
}

/* ── `tepna-seqnet/2`: several members of ONE architecture in one file, numbers stored as bytes ─────
   `tepna-seqnet/1` writes each number as decimal text, which costs about eleven characters a
   number. A file of five members holds 1.1 million numbers, so /2 stores each layer as base64 of
   little-endian IEEE 754 values, `f32` (4 bytes) or `f16` (2 bytes), and the file's `storage`
   field says which. The decoder below is written out — no `atob`, no `Buffer`, no `Float16Array` —
   so node, a browser and a worker read the same bytes the same way. */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_AT = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

/** Standard base64 (padded, no line breaks) → bytes. Any other character is a refusal. */
function b64ToBytes(str) {
  const n = str.length;
  if (n % 4 !== 0) throw new Error(`base64 length ${n} is not a multiple of 4`);
  const pad = n === 0 ? 0 : str.charCodeAt(n - 1) === 61 ? (str.charCodeAt(n - 2) === 61 ? 2 : 1) : 0;
  const out = new Uint8Array((n / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < n; i += 4) {
    let acc = 0;
    for (let j = 0; j < 4; j++) {
      const c = str.charCodeAt(i + j);
      const isPad = c === 61 && i + j >= n - pad;
      const v = isPad ? 0 : c < 128 ? B64_AT[c] : -1;
      if (v < 0) throw new Error(`base64 holds a character outside the alphabet at ${i + j}`);
      acc = acc * 64 + v;
    }
    if (o < out.length) out[o++] = (acc >>> 16) & 255;
    if (o < out.length) out[o++] = (acc >>> 8) & 255;
    if (o < out.length) out[o++] = acc & 255;
  }
  return out;
}

/** One IEEE 754 half (16 bits) → the number it encodes, exactly. */
function halfToNumber(h) {
  const sign = h & 0x8000 ? -1 : 1,
    exp = (h >>> 10) & 31,
    frac = h & 1023;
  if (exp === 0) return sign * frac * 2 ** -24;
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * (1 + frac / 1024) * 2 ** (exp - 15);
}

/** Bytes of one layer → Float32Array, by the file's storage kind. A length that does not fit is a refusal. */
function bytesToFloats(bytes, storage, count) {
  const width = storage === 'f32' ? 4 : storage === 'f16' ? 2 : 0;
  if (!width) throw new Error(`unknown storage "${storage}" (f32 or f16)`);
  if (bytes.length !== count * width) throw new Error(`a layer holds ${bytes.length} bytes, and its shape asks for ${count} × ${width}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = width === 4 ? dv.getFloat32(i * 4, true) : halfToNumber(dv.getUint16(i * 2, true));
  return out;
}

/**
 * Parse a `tepna-seqnet/2` file into one model per member, each of the shape `loadWeights` returns,
 * so `seqnetForward` runs a member unchanged. Every member must carry the same layer names and
 * shapes as the first: members of two architectures cannot be averaged.
 */
function loadMembers(json) {
  if (!json || json.format !== 'tepna-seqnet/2') throw new Error('not a tepna-seqnet/2 file');
  if (!Array.isArray(json.members) || !json.members.length) throw new Error('the file holds no member');
  let shapeKey = null;
  return json.members.map((m, mi) => {
    const w = {};
    for (const [name, { shape, b64 }] of Object.entries(m.layers || {})) {
      const count = shapeCount(shape, `member ${mi} layer ${name}`);
      const data = bytesToFloats(b64ToBytes(b64), json.storage, count);
      for (let i = 0; i < count; i++) if (!Number.isFinite(data[i])) throw new Error(`member ${mi} layer ${name} holds a value that is not a finite number`);
      w[name] = { shape, data };
    }
    const key = JSON.stringify(
      Object.keys(w)
        .sort()
        .map((k) => [k, w[k].shape])
    );
    if (shapeKey === null) shapeKey = key;
    else if (key !== shapeKey) throw new Error(`member ${mi} does not have the layers and shapes of member 0`);
    return { arch: json.arch, meta: { file: m.file || null, sha256: m.sha256 || null }, w };
  });
}

/* ── THE STAGE-NETWORK FILE OF A PAGE, AND ITS INPUT TENSOR ──────────────────────────────────────
   ONE COPY FOR EACH STAGER. `oxydex-stager.js` and `ecgdex-stager.js` held the same two functions until
   `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md` (open item after KL-2) moved them here. Both stagers
   already import this module, so no page gets a new script. The epoch width is the one fact of the node:
   each stager hands its own in, so this module holds no copy of a layout. */
const STAGE_NET_FORMAT = 'tepna-seqnet/2';
const STAGE_NET_DECODE = 'mean-argmax';
const STAGE_NET_CLIP = 8;

/**
 * Parse + validate a `tepna-seqnet/2` stage-network file for a layout of `epochS`-second epochs. Throws
 * with a plain reason; never a half-read model.
 */
function parseStageNet(json, epochS) {
  if (!json || json.format !== STAGE_NET_FORMAT) throw new Error(`not a ${STAGE_NET_FORMAT} model file`);
  const names = json.inputs && json.inputs.names;
  const prefixes = json.inputs && json.inputs.block_prefixes;
  if (!Array.isArray(names) || !names.length) throw new Error('the model file names no inputs');
  if (!Array.isArray(prefixes) || !prefixes.length) throw new Error('the model file names no input blocks');
  if (json.decode !== STAGE_NET_DECODE) throw new Error(`the model file asks for decode "${json.decode}", and this node knows ${STAGE_NET_DECODE} only`);
  if (json.epoch_seconds !== epochS) throw new Error(`the model file reads ${json.epoch_seconds} s epochs, and this layout makes ${epochS} s ones`);
  const members = loadMembers(json);
  const stem = members[0].w['stem.weight'];
  if (!stem) throw new Error('the model file has no stem.weight');
  const kin = stem.shape[1];
  if (kin !== names.length + 1 + prefixes.length) throw new Error(`stem width ${kin} ≠ ${names.length} names + 1 missing-fraction + ${prefixes.length} presence flags`);
  const K = json.arch && json.arch.K;
  if (!Array.isArray(json.classes) || json.classes.length !== K) throw new Error('the class list is not as long as the head is wide');
  return { id: json.id || null, members, names, prefixes, classes: json.classes, source: json.source || null, storage: json.storage || null };
}

/**
 * seqnet.py's tensorise, by NAME: the file's columns in the file's order, then `miss` (the share of the
 * epoch's columns that are not measured), then one presence flag per block (1 when any cell of the
 * block's columns is measured anywhere in the night). Not measured → 0, values cut to ±8. A name the
 * layout does not make is a refusal, never a zero column.
 */
function tensoriseByNames(feat, names, prefixes) {
  const idx = new Map(feat.names.map((nm, j) => [nm, j]));
  const cols = names.map((nm) => {
    const j = idx.get(nm);
    if (j === undefined) throw new Error(`the model file expects feature "${nm}", which this layout does not produce`);
    return j;
  });
  const T = feat.X.length / feat.k;
  const kk = cols.length;
  const kin = kk + 1 + prefixes.length;
  const presence = prefixes.map((pre) => {
    for (let c = 0; c < kk; c++) {
      if (!names[c].startsWith(pre)) continue;
      for (let t = 0; t < T; t++) if (Number.isFinite(feat.X[t * feat.k + cols[c]])) return 1;
    }
    return 0;
  });
  const X = new Float32Array(T * kin);
  for (let t = 0; t < T; t++) {
    let miss = 0;
    for (let c = 0; c < kk; c++) {
      let v = feat.X[t * feat.k + cols[c]];
      if (!Number.isFinite(v)) {
        miss++;
        v = 0;
      }
      X[t * kin + c] = v > STAGE_NET_CLIP ? STAGE_NET_CLIP : v < -STAGE_NET_CLIP ? -STAGE_NET_CLIP : v;
    }
    X[t * kin + kk] = miss / kk;
    for (let b = 0; b < prefixes.length; b++) X[t * kin + kk + 1 + b] = presence[b];
  }
  return { X, kin, T, presence };
}

/** 1×1 conv: X[T][cin] → Y[T][cout]. weight [cout][cin][1], bias [cout]. */
function conv1x1(X, T, cin, weight, bias, cout) {
  const Y = new Float32Array(T * cout);
  for (let t = 0; t < T; t++) {
    const xo = t * cin,
      yo = t * cout;
    for (let o = 0; o < cout; o++) {
      let s = bias[o];
      const wo = o * cin;
      for (let i = 0; i < cin; i++) s += weight[wo + i] * X[xo + i];
      Y[yo + o] = s;
    }
  }
  return Y;
}

/** Dilated 'same' conv, kernel k, dilation d, padding d·(k−1)/2: X[T][C] → Y[T][C]. weight [C][C][k]. */
function convDilated(X, T, C, k, d, weight, bias) {
  const Y = new Float32Array(T * C),
    pad = (d * (k - 1)) / 2;
  for (let t = 0; t < T; t++) {
    const yo = t * C;
    for (let o = 0; o < C; o++) {
      let s = bias[o];
      const wo = o * C * k;
      for (let j = 0; j < k; j++) {
        const tt = t - pad + j * d;
        if (tt < 0 || tt >= T) continue;
        const xo = tt * C,
          wj = wo + j;
        for (let i = 0; i < C; i++) s += weight[wj + i * k] * X[xo + i];
      }
      Y[yo + o] = s;
    }
  }
  return Y;
}

/** GroupNorm over (channels-in-group × T), per sample, then affine. In place on a [T][C] array. */
function groupNorm(X, T, C, groups, eps, gamma, beta) {
  const per = C / groups;
  for (let g = 0; g < groups; g++) {
    const c0 = g * per,
      c1 = c0 + per;
    let mean = 0;
    for (let t = 0; t < T; t++) for (let c = c0; c < c1; c++) mean += X[t * C + c];
    mean /= T * per;
    let v = 0;
    for (let t = 0; t < T; t++)
      for (let c = c0; c < c1; c++) {
        const dlt = X[t * C + c] - mean;
        v += dlt * dlt;
      }
    const inv = 1 / Math.sqrt(v / (T * per) + eps);
    for (let t = 0; t < T; t++)
      for (let c = c0; c < c1; c++) {
        const i = t * C + c;
        X[i] = (X[i] - mean) * inv * gamma[c] + beta[c];
      }
  }
  return X;
}

/** One residual block: x + c2(gelu(gn(c1(x)))). */
function block(X, T, C, k, d, w, i, groups, eps) {
  const p = `blocks.${i}.`;
  const h = convDilated(X, T, C, k, d, w[p + 'c1.weight'].data, w[p + 'c1.bias'].data);
  groupNorm(h, T, C, groups, eps, w[p + 'n.weight'].data, w[p + 'n.bias'].data);
  for (let j = 0; j < h.length; j++) h[j] = gelu(h[j]);
  const y = conv1x1(h, T, C, w[p + 'c2.weight'].data, w[p + 'c2.bias'].data, C);
  for (let j = 0; j < y.length; j++) y[j] += X[j];
  return y;
}

/** One GRU direction. X[T][C] → H[T][C]; `reverse` runs t from T−1 down and writes into the same t. */
function gruDirection(X, T, C, Wih, Whh, bih, bhh, reverse) {
  const H = new Float32Array(T * C),
    h = new Float32Array(C),
    gi = new Float32Array(3 * C),
    gh = new Float32Array(3 * C);
  for (let step = 0; step < T; step++) {
    const t = reverse ? T - 1 - step : step,
      xo = t * C;
    for (let g = 0; g < 3 * C; g++) {
      let si = bih[g],
        sh = bhh[g];
      const wo = g * C;
      for (let i = 0; i < C; i++) {
        si += Wih[wo + i] * X[xo + i];
        sh += Whh[wo + i] * h[i];
      }
      gi[g] = si;
      gh[g] = sh;
    }
    for (let c = 0; c < C; c++) {
      const r = sigmoid(gi[c] + gh[c]);
      const z = sigmoid(gi[C + c] + gh[C + c]);
      const n = Math.tanh(gi[2 * C + c] + r * gh[2 * C + c]);
      h[c] = (1 - z) * n + z * h[c];
    }
    H.set(h, xo);
  }
  return H;
}

/**
 * Forward pass. X: Float32Array [T][kin] (already tensorised: features, missing fraction, presence flags).
 * Returns { logits: [T][K], proba: [T][K], hidden: [T][2ch] } as Float32Arrays, plus T and K.
 */
function seqnetForward(model, X, T, opts = {}) {
  const { arch, w } = model;
  const C = arch.ch,
    K = arch.K,
    k = arch.k,
    groups = arch.groupnorm_groups,
    eps = arch.gn_eps;
  const kin = w['stem.weight'].shape[1];
  if (X.length !== T * kin) throw new Error(`seqnetForward: X has ${X.length} values, expected T·kin = ${T}·${kin}`);
  for (let i = 0; i < X.length; i++) if (!Number.isFinite(X[i])) throw new Error(`seqnetForward: the input of epoch ${Math.floor(i / kin)} holds a value that is not a finite number`);
  let h = conv1x1(X, T, kin, w['stem.weight'].data, w['stem.bias'].data, C);
  const taps = { stem: opts.taps ? Float32Array.from(h) : null };
  arch.dilations.forEach((d, i) => {
    h = block(h, T, C, k, d, w, i, groups, eps);
    if (opts.taps && i === 0) taps.block0 = Float32Array.from(h);
  });
  if (opts.taps) taps.blocks = Float32Array.from(h);
  const fwd = gruDirection(h, T, C, w['gru.weight_ih_l0'].data, w['gru.weight_hh_l0'].data, w['gru.bias_ih_l0'].data, w['gru.bias_hh_l0'].data, false);
  const bwd = gruDirection(h, T, C, w['gru.weight_ih_l0_reverse'].data, w['gru.weight_hh_l0_reverse'].data, w['gru.bias_ih_l0_reverse'].data, w['gru.bias_hh_l0_reverse'].data, true);
  const hidden = new Float32Array(T * 2 * C);
  for (let t = 0; t < T; t++) {
    hidden.set(fwd.subarray(t * C, t * C + C), t * 2 * C);
    hidden.set(bwd.subarray(t * C, t * C + C), t * 2 * C + C);
  }
  const logits = conv1x1(hidden, T, 2 * C, w['out.weight'].data, w['out.bias'].data, K);
  const proba = new Float32Array(T * K);
  for (let t = 0; t < T; t++) {
    let m = -Infinity;
    for (let c = 0; c < K; c++) m = Math.max(m, logits[t * K + c]);
    let s = 0;
    for (let c = 0; c < K; c++) {
      const e = Math.exp(logits[t * K + c] - m);
      proba[t * K + c] = e;
      s += e;
    }
    /* A logit that is NaN or +Infinity makes `s` NaN. A NaN posterior has no largest class, so each reader's
       search would keep its start class: the refusal here is the one place that all readers share. */
    if (!Number.isFinite(s) || !(s > 0)) throw new Error(`seqnetForward: the posterior of epoch ${t} is not a finite number`);
    for (let c = 0; c < K; c++) proba[t * K + c] /= s;
  }
  return { logits, proba, hidden, T, K, taps };
}

/**
 * seqnet.py / stage-lab.mjs fold hash: the night's 5-fold bucket from its cohort + id (31-multiplier string hash,
 * uint32). With `groupSubjects`, SHHS1 and SHHS2 nights of one subject share a key so they land in one fold.
 */
function foldOf(cohort, nid, groupSubjects) {
  const key = groupSubjects && /^shhs[12]-/.test(nid) ? 'shhs' + nid.replace(/^shhs[12]-/, '') : cohort + nid;
  let h = 0;
  for (const ch of key) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  return h % 5;
}

/**
 * HMM Viterbi exactly as seqnet.py: D = log(P + 1e-9) − logPrior, D[0] += logPrior, then max-product with logT.
 *
 * THE FIRST EPOCH'S TWO PRIOR TERMS ARE THE MODEL, NOT A SLIP (reviewer item 685, F1). The emission is the
 * scaled likelihood P/prior, and the start distribution is the prior, so their logs cancel at epoch 0 only.
 * The line keeps both terms so the arithmetic stays that of seqnet.py bit for bit.
 *
 * A posterior that is not a probability is a refusal. Each search below starts at class 0 and a NaN is
 * larger than nothing, so a NaN row returned class 0 for every epoch.
 */
function viterbi(P, T, K, logT, logPrior) {
  for (let i = 0; i < T * K; i++) if (!(P[i] >= 0) || !Number.isFinite(P[i])) throw new Error(`viterbi: the posterior of epoch ${Math.floor(i / K)} holds ${P[i]}, which is not a probability`);
  const D = new Float64Array(T * K),
    B = new Int32Array(T * K);
  for (let c = 0; c < K; c++) D[c] = Math.log(P[c] + 1e-9) - logPrior[c] + logPrior[c];
  for (let t = 1; t < T; t++) {
    for (let c = 0; c < K; c++) {
      let best = -Infinity,
        arg = 0;
      for (let p = 0; p < K; p++) {
        const v = D[(t - 1) * K + p] + logT[p * K + c];
        if (v > best) {
          best = v;
          arg = p;
        }
      }
      D[t * K + c] = Math.log(P[t * K + c] + 1e-9) - logPrior[c] + best;
      B[t * K + c] = arg;
    }
  }
  const path = new Int32Array(T);
  let arg = 0,
    best = -Infinity;
  for (let c = 0; c < K; c++)
    if (D[(T - 1) * K + c] > best) {
      best = D[(T - 1) * K + c];
      arg = c;
    }
  path[T - 1] = arg;
  for (let t = T - 1; t > 0; t--) path[t - 1] = B[t * K + path[t]];
  return path;
}

/* One export list, no `export function` / `export const`: the owned bundler leaves `export function` in place and
   rewrites `export const X =` to `__exports.X =` (dropping the local binding); plain declarations + this list serve
   node, the tests and the OxyDex bundle alike. */
export { erf, loadWeights, loadMembers, b64ToBytes, halfToNumber, bytesToFloats, seqnetForward, foldOf, viterbi, STAGE_NET_FORMAT, parseStageNet, tensoriseByNames };
