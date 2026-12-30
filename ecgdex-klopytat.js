// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/*
 * ecgdex-klopytat.js — Klopytat: PVC calls from one ECG lead at 130 Hz.
 *
 * A JavaScript port of the frozen caller of Klopytat plan 15, arm T, run 3 (one of its three runs; the
 * plan met its eight limits in each of them). The path: the ECGDex beats → 20 measures of each beat
 * against one normal template of the record → ten small recurrent nets on the spectrum of the 8 s around
 * the beat → five merges → one score. Above 0 is a PVC call. A beat with too much time around it that no
 * normal stretch explains is refused, and it gets no answer.
 *
 * It is EXPERIMENTAL. The limits were met on development records only, and no blind test ran. A second
 * line, about the PVCs inside noise that it does not refuse, failed. Later work did not pass its own
 * limits. The reader-facing text is in `LIMITS`, so no surface words its own.
 *
 * Where the direction of the main wave is not clear, the marks of the beats can sit on the wrong wave. The
 * caller then runs on the marks of both directions, and it keeps an answer only where the two agree
 * (`directionRule`). The nets always read the samples as stored.
 *
 * The release is Klopytat v0.2.0, https://github.com/Plantucha/klopytat. The code is Apache-2.0, and the
 * numbers of the nets are CC BY 4.0 (`THIRD-PARTY.md`).
 *
 * The caller costs seconds to minutes on a night, so `ECGDSP.analyze` does not run it: the page does, in
 * slices (`start` → `step` → `finish`), after the first paint.
 */
(function (host) {
  /* The whole caller is one function of its global, so the page and its worker run the same source. */
  function klopytat(global) {
    'use strict';
    const FS = 130,
      A = 10,
      B = 14,
      C1 = 16,
      C2 = 46,
      CH = 300 * FS,
      MARGIN = 8 * FS,
      N_NET = 10,
      N_FOLD = 5;
    // scipy: butter(3, [8, 40], 'band', fs=130, output='sos'), and butter(2, [0.7, 20], 'band', fs=130, output='sos')
    const HP = [
        [0.1606897403705009, 0.0, -0.1606897403705009, 1.0, -0.5648280423739103, 0.012083636743960794],
        [1.0, 2.0, 1.0, 1.0, 0.4583465886142357, 0.4556493362385609],
        [1.0, -2.0, 1.0, 1.0, -1.5924975905404524, 0.7318415521851518]
      ],
      LP = [
        [0.12895969552307907, 0.25791939104615813, 0.12895969552307907, 1.0, -0.7587859534170532, 0.2889360874175625],
        [1.0, -2.0, 1.0, 1.0, -1.9522958230785796, 0.9534852195915611]
      ];
    const PAIRS = [];
    for (let a = 0; a < N_FOLD; a++) for (let b = a + 1; b < N_FOLD; b++) PAIRS.push([a, b]);

    /* ── numeric parts ─────────────────────────────────────────────────────────────────────────── */
    const median = (v) => {
      const s = Float64Array.from(v).sort(),
        n = s.length;
      return n === 0 ? NaN : n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
    };
    function bisect(a, x, right) {
      let lo = 0,
        hi = a.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (a[m] < x || (right && a[m] === x)) lo = m + 1;
        else hi = m;
      }
      return lo;
    }
    /** Forward and backward over second-order sections, with an odd reflection at both ends. */
    function sosfiltfilt(sos, x) {
      const n = x.length,
        pad = 3 * (2 * sos.length + 1);
      if (n <= pad) return null;
      const e = new Float64Array(n + 2 * pad);
      for (let i = 0; i < pad; i++) {
        e[i] = 2 * x[0] - x[pad - i];
        e[pad + n + i] = 2 * x[n - 1] - x[n - 2 - i];
      }
      e.set(x, pad);
      // the state of each section after a long input of ones
      let scale = 1;
      const zi = sos.map(([b0, b1, b2, , a1, a2]) => {
        const g = (b0 + b1 + b2) / (1 + a1 + a2),
          z = [scale * (g - b0), scale * (b2 - a2 * g)];
        scale *= g;
        return z;
      });
      for (let pass = 0; pass < 2; pass++) {
        const first = e[0];
        sos.forEach(([b0, b1, b2, , a1, a2], s) => {
          let z0 = zi[s][0] * first,
            z1 = zi[s][1] * first;
          for (let i = 0; i < e.length; i++) {
            const v = e[i],
              y = b0 * v + z0;
            z0 = b1 * v - a1 * y + z1;
            z1 = b2 * v - a2 * y;
            e[i] = y;
          }
        });
        e.reverse();
      }
      return e.slice(pad, pad + n);
    }

    /* ── the normal template, and where it fires ───────────────────────────────────────────────── */
    /** Cosine and gain of template t at each start position of h[a, b). */
    function ncc(h, a, b, t) {
      const n = t.length,
        N = b - a,
        M = N - n + 1,
        m = new Float64Array(N),
        g = new Float64Array(N);
      let mt = 0;
      for (let i = 0; i < n; i++) mt += t[i] / n;
      const t0 = t.map((v) => v - mt);
      let e = 0;
      for (const v of t0) e += v * v;
      e = Math.sqrt(e) + 1e-9;
      // both arrays are in beat coordinates: the entry of start i is at i + A, and the ends stay 0
      for (let i = 0; i < M; i++) {
        let c = 0,
          s = 0,
          q = 0;
        for (let k = 0; k < n; k++) {
          const v = h[a + i + k];
          c += v * t0[k];
          s += v;
          q += v * v;
        }
        m[i + A] = c / (Math.sqrt(Math.max(q - (s * s) / n, 1e-6)) * e);
        g[i + A] = c / (e * e);
      }
      return { m, g };
    }
    /** The best fits go first, and each one blocks the 32 samples on both sides. */
    function fires(m, g) {
      const c = [];
      for (let i = 0; i < m.length; i++) if (m[i] > 0.7 && g[i] > 0.4 && g[i] < 2.5) c.push(i);
      c.sort((p, q) => m[q] - m[p]);
      const blocked = new Uint8Array(m.length),
        o = [];
      for (const j of c) {
        if (!blocked[j]) {
          o.push(j);
          blocked.fill(1, Math.max(0, j - 32), j + 33);
        }
        if (o.length > 1500) break;
      }
      return o.sort((p, q) => p - q);
    }
    /** The sample-wise median of the stretches [p - a, p + b) of x. */
    function medianSeg(x, P, a, b) {
      const out = new Float64Array(a + b),
        col = new Float64Array(P.length);
      for (let k = 0; k < a + b; k++) {
        for (let i = 0; i < P.length; i++) col[i] = x[Math.min(Math.max(P[i], a), x.length - b - 1) - a + k];
        out[k] = median(col);
      }
      return out;
    }
    const blocksOf = (N) => {
      const o = [];
      for (let s = 0; s < N; s += CH) o.push({ s, a: Math.max(0, s - MARGIN), b: Math.min(N, s + CH + MARGIN) });
      return o;
    };
    /** One template for the record: three rounds of fire and median. `null` when no beat has a full window. */
    function recordTemplate(h, l, P, N) {
      const pp = P.filter((p) => p >= 60 && p < N - 60);
      if (!pp.length) return null;
      const all = (t) => {
        const o = [];
        for (const { s, a, b } of blocksOf(N)) {
          if (b - a < 200) continue;
          const { m, g } = ncc(h, a, b, t);
          for (const f of fires(m, g)) if (f + a >= s && f + a < s + CH) o.push(f + a);
        }
        return o;
      };
      let t = medianSeg(h, pp, A, B);
      for (let r = 0; r < 3; r++) {
        const f = all(t);
        if (f.length < 10) break;
        t = medianSeg(h, f, A, B);
      }
      const f = all(t);
      return { t, wide: medianSeg(l, f.length >= 10 ? f : pp, C1, C2) };
    }

    /* ── the measures of each beat ─────────────────────────────────────────────────────────────── */
    const N_GEO = 18,
      LAG = 5,
      WIDE = C1 + C2;
    const norm = (y) => {
      let s = 0;
      for (const v of y) s += v * v;
      return Math.sqrt(s);
    };
    function wideAt(x, p, n) {
      const c = Math.min(Math.max(p, C1), n - C2 - 1),
        y = x.slice(c - C1, c + C2);
      let m = 0;
      for (const v of y) m += v / WIDE;
      return y.map((v) => v - m);
    }
    function levy(y) {
      let s = 0,
        q = 0;
      for (const v of y) q += v * v;
      for (let i = 0; i < WIDE - LAG - 1; i++) s += y[i] * (y[i + LAG + 1] - y[i + LAG]) - y[i + LAG] * (y[i + 1] - y[i]);
      return (0.5 * s) / (q + 1e-9);
    }
    /** `G`: the 18 inputs of the merge for each beat (NaN = not measured) · `rr`: local interval in samples. */
    function geometry(x, P) {
      const N = x.length,
        n = P.length,
        G = new Float32Array(n * N_GEO).fill(NaN),
        rrOut = new Float64Array(n).fill(NaN),
        normal = [],
        h = sosfiltfilt(HP, x),
        l = sosfiltfilt(LP, x),
        T = h && l && recordTemplate(h, l, P, N);
      if (!T) return { G, rr: rrOut, normal };
      const tn = norm(T.t) + 1e-9;
      let mw = 0;
      for (const v of T.wide) mw += v / WIDE;
      const W = T.wide.map((v) => v - mw),
        nW = norm(W) + 1e-9,
        lw = levy(W),
        lg = (v) => Math.log(Math.max(v, 1e-3)),
        c4 = (v) => Math.min(Math.max(v, 0), 4);
      for (const { s, a, b } of blocksOf(N)) {
        const near = [],
          own = [];
        for (let i = bisect(P, a + 60); i < n && P[i] < b - 60; i++) {
          near.push(i);
          if (P[i] >= s && P[i] < s + CH) own.push(i);
        }
        if (near.length < 20 || !own.length) continue;
        const { m, g } = ncc(h, a, b, T.t),
          f = fires(m, g);
        if (f.length < 10) continue;
        for (const v of f) if (v + a >= s && v + a < s + CH) normal.push(v + a);
        const ll = l.subarray(a, b),
          len = b - a,
          rf = f.map((p) => {
            const y = wideAt(ll, p, len);
            let q = 0;
            for (let i = 0; i < WIDE; i++) q += (y[i] - W[i]) ** 2;
            return Math.sqrt(q) / nW;
          });
        const Y = own.map((k) => wideAt(ll, P[k] - a, len)),
          U = Y.map((y) => {
            const q = norm(y) + 1e-9;
            return y.map((v) => v / q);
          }),
          dot = (p, q) => {
            let c = 0;
            for (let i = 0; i < WIDE; i++) c += p[i] * q[i];
            return c;
          },
          cosW = U.map((u) => dot(u, W) / nW),
          odd = cosW.map((c, i) => i).filter((i) => cosW[i] < 0.9);
        own.forEach((k, z) => {
          const c = P[k] - a,
            w0 = Math.max(0, c - 6);
          let jm = w0;
          for (let j = w0; j < Math.min(c + 7, len); j++) if (m[j] > m[jm]) jm = j;
          const i = bisect(f, c),
            iv = [];
          for (let j = Math.max(0, i - 10); j < Math.min(i + 10, f.length - 1); j++) {
            const d = f[j + 1] - f[j];
            if (d > 39 && d < 260) iv.push(d);
          }
          const rr = iv.length >= 4 ? median(iv) : NaN,
            pi = bisect(f, c - 8) - 1,
            ni = bisect(f, c + 8, true),
            pg = pi >= 0 ? (c - f[pi]) / rr : NaN,
            ng = ni < f.length ? (f[ni] - c) / rr : NaN,
            cnt = !Number.isNaN(rr) ? (bisect(f, c + 4 * rr) - bisect(f, c - 4 * rr, true)) / 8 : NaN;
          // the empty seat: the best normal beat at the expected time after the last normal beat
          let seat = NaN;
          if (!Number.isNaN(rr) && pi >= 0) {
            const e = f[pi] + rr,
              r1 = Math.trunc(Math.max(e - 0.15 * rr, c + 9)),
              r2 = Math.trunc(e + 0.15 * rr) + 1;
            if (r2 > r1 && r2 < len) {
              seat = -Infinity;
              for (let j = r1; j < r2; j++) if (m[j] > seat) seat = m[j];
            } else if (r2 <= r1) seat = m[jm];
          }
          const y = Y[z],
            amp = norm(y) / nW,
            be = dot(y, W) / nW ** 2;
          let res = 0,
            qrs = 0,
            tw = 0,
            abs = 0,
            en = 0;
          for (let j = 0; j < WIDE; j++) {
            res += (y[j] - be * W[j]) ** 2;
            abs += Math.abs(y[j]);
            if (j >= 8 && j < 26) qrs += y[j];
            if (j >= 36) tw += y[j];
          }
          const same = [];
          for (const o of odd) if (Math.abs(P[own[o]] - a - c) > 9) same.push(dot(U[z], U[o]));
          same.sort((p, q) => q - p);
          for (let j = c - A; j < c + B; j++) en += h[a + j] ** 2;
          const lv = levy(y);
          G.set(
            [
              m[jm],
              lg(g[jm]),
              c4(pg),
              c4(ng),
              c4(pg + ng),
              cnt,
              seat,
              cosW[z],
              lg(amp),
              lg(Math.sqrt(res) / nW),
              same.length ? same[0] : 0,
              same.length > 1 ? same[1] : 0,
              same.length > 4 ? same[4] : 0,
              (-qrs * tw) / ((abs / 2) ** 2 + 1e-9),
              lg(median(rf.slice(Math.max(0, i - 5), i + 5))),
              lg(Math.sqrt(en) / tn),
              lv,
              lv - lw
            ],
            k * N_GEO
          );
          rrOut[k] = rr;
        });
      }
      return { G, rr: rrOut, normal: [...new Set(normal)].sort((p, q) => p - q) };
    }

    /* ── the spectrum around a beat ────────────────────────────────────────────────────────────── */
    const NFFT = 256,
      HOP = 128,
      SEG = 1600,
      NMEL = 48,
      FRAMES = 11,
      MID = 5;
    /** 130 Hz → 200 Hz: the polyphase filter of scipy.signal.resample_poly(x, 20, 13). */
    function resample200(x) {
      const up = 20,
        down = 13,
        half = 10 * up,
        i0 = (v) => {
          let s = 1,
            t = 1;
          for (let k = 1; k < 40; k++) {
            t *= (v / (2 * k)) ** 2;
            s += t;
          }
          return s;
        };
      const taps = new Float64Array(2 * half + 1);
      let sum = 0;
      for (let i = 0; i <= 2 * half; i++) {
        const k = i - half,
          u = (Math.PI * k) / up;
        taps[i] = ((k === 0 ? 1 : Math.sin(u) / u) / up) * (i0(5 * Math.sqrt(Math.max(0, 1 - (k / half) ** 2))) / i0(5));
        sum += taps[i];
      }
      const n = Math.ceil((x.length * up) / down),
        out = new Float32Array(n);
      for (let j = 0; j < n; j++) {
        const t = j * down;
        const last = Math.min(x.length - 1, Math.floor((t + half) / up));
        let s = 0,
          k = Math.max(0, Math.ceil((t - half) / up));
        for (let q = t - k * up + half; k <= last; k++, q -= up) s += x[k] * taps[q];
        out[j] = (s * up) / sum;
      }
      return out;
    }
    const HANN = Float64Array.from({ length: NFFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT));
    const COS = Float64Array.from({ length: NFFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / NFFT)),
      SIN = Float64Array.from({ length: NFFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / NFFT));
    const REV = Uint8Array.from({ length: NFFT }, (_, i) => {
      let r = 0;
      for (let k = 0; k < 8; k++) r |= ((i >> k) & 1) << (7 - k);
      return r;
    });
    const MEL = (() => {
      const mel = (f) => 2595 * Math.log10(1 + f / 700),
        hz = (m) => 700 * (10 ** (m / 2595) - 1),
        e = Array.from({ length: NMEL + 2 }, (_, i) => hz(mel(0.5) + ((mel(40) - mel(0.5)) * i) / (NMEL + 1)));
      return Array.from({ length: NMEL }, (_, i) => {
        const row = [];
        for (let k = 0; k <= NFFT / 2; k++) {
          const f = (k * 200) / NFFT,
            v = Math.min((f - e[i]) / (e[i + 1] - e[i]), (e[i + 2] - f) / (e[i + 2] - e[i + 1]));
          if (v > 0) row.push([k, v]);
        }
        return row;
      });
    })();
    const _re = new Float64Array(NFFT),
      _im = new Float64Array(NFFT),
      _pw = new Float64Array(NFFT / 2 + 1);
    /** 11 frames of 48 log bands around position p of the 200 Hz signal. The signal holds its end values. */
    function spectrum(y, p, out) {
      const last = y.length - 1;
      for (let fr = 0; fr < FRAMES; fr++) {
        const s = p - SEG / 2 + fr * HOP;
        for (let i = 0; i < NFFT; i++) {
          _re[REV[i]] = y[Math.min(Math.max(s + i, 0), last)] * HANN[i];
          _im[i] = 0;
        }
        for (let size = 2; size <= NFFT; size *= 2) {
          const half = size / 2,
            st = NFFT / size;
          for (let i = 0; i < NFFT; i += size)
            for (let k = 0; k < half; k++) {
              const c = COS[k * st],
                d = SIN[k * st],
                u = i + k,
                v = u + half,
                tr = _re[v] * c - _im[v] * d,
                ti = _re[v] * d + _im[v] * c;
              _re[v] = _re[u] - tr;
              _im[v] = _im[u] - ti;
              _re[u] += tr;
              _im[u] += ti;
            }
        }
        for (let k = 0; k <= NFFT / 2; k++) _pw[k] = _re[k] * _re[k] + _im[k] * _im[k];
        for (let b = 0; b < NMEL; b++) {
          let v = 0;
          for (const [k, w] of MEL[b]) v += w * _pw[k];
          out[fr * NMEL + b] = Math.log10(v + 1e-10);
        }
      }
    }

    /* ── the nets ──────────────────────────────────────────────────────────────────────────────── */
    const H = 64;
    function bytesOf(b64) {
      const s = atob(b64),
        u = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
      return u;
    }
    let _nets = null;
    /** The net file: `ECGKlopytat.net` when a host set it, or the JSON block of the page. */
    function netData() {
      if (!global.ECGKlopytat.net && global.document) {
        const el = global.document.getElementById('ecKlopytatNet'),
          txt = el && el.textContent;
        if (txt && txt.trim()) global.ECGKlopytat.net = JSON.parse(txt);
      }
      return global.ECGKlopytat.net || null;
    }
    /** The weights: one signed byte for each weight, with one scale for each row. Every other number is float32. */
    function nets() {
      if (_nets) return _nets;
      const src = netData();
      if (!src) return null;
      const q = new Int8Array(bytesOf(src.weights).buffer),
        f = new Float32Array(bytesOf(src.numbers).buffer);
      let iq = 0,
        jf = 0;
      const vec = (n) => f.subarray(jf, (jf += n)),
        mat = (r, c) => {
          const w = new Float32Array(r * c),
            sc = vec(r);
          for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) w[i * c + j] = q[iq++] * sc[i];
          return w;
        },
        gru = (inp) => ({ inp, wi: mat(3 * H, inp), wh: mat(3 * H, H), bi: vec(3 * H), bh: vec(3 * H) });
      const list = [];
      for (let k = 0; k < N_NET; k++)
        list.push({ gain: vec(NMEL), shift: vec(NMEL), l0f: gru(NMEL), l0b: gru(NMEL), l1f: gru(2 * H), l1b: gru(2 * H), w1: mat(H, 2 * H), b1: vec(H), w2: mat(2, H), b2: vec(2) });
      const merges = [];
      for (let k = 0; k < N_FOLD; k++)
        merges.push({ mu: vec(20), sd: vec(20), lo: vec(2), hi: vec(2), thr: vec(1)[0], lim: vec(1)[0], w0: vec(32 * 40), b0: vec(32), w1: vec(32 * 32), b1: vec(32), w2: vec(32), b2: vec(1)[0] });
      if (iq !== q.length || jf !== f.length) throw new Error('ecgdex-klopytat: the net file does not have the expected size');
      return (_nets = { list, merges });
    }
    const sig = (v) => 1 / (1 + Math.exp(-v));
    const _g = new Float32Array(3 * H),
      _r = new Float32Array(3 * H);
    /** One step of a gated recurrent layer, in place on `h`. The three parts are reset, update and new. */
    function gruStep(L, x, xo, h) {
      const { inp, wi, wh, bi, bh } = L;
      for (let i = 0; i < 3 * H; i++) {
        let a = 0,
          b = 0,
          c = 0,
          d = 0;
        const o = i * inp;
        for (let j = 0; j < inp; j += 4) {
          a += wi[o + j] * x[xo + j];
          b += wi[o + j + 1] * x[xo + j + 1];
          c += wi[o + j + 2] * x[xo + j + 2];
          d += wi[o + j + 3] * x[xo + j + 3];
        }
        _g[i] = a + b + c + d + bi[i];
        a = b = c = d = 0;
        const u = i * H;
        for (let j = 0; j < H; j += 4) {
          a += wh[u + j] * h[j];
          b += wh[u + j + 1] * h[j + 1];
          c += wh[u + j + 2] * h[j + 2];
          d += wh[u + j + 3] * h[j + 3];
        }
        _r[i] = a + b + c + d + bh[i];
      }
      for (let i = 0; i < H; i++) {
        const r = sig(_g[i] + _r[i]),
          z = sig(_g[H + i] + _r[H + i]);
        h[i] = (1 - z) * Math.tanh(_g[2 * H + i] + r * _r[2 * H + i]) + z * h[i];
      }
    }
    const _x = new Float32Array(FRAMES * NMEL),
      _m = new Float32Array(FRAMES * 2 * H),
      _top = new Float32Array(2 * H);
    function netLogits(N, S, out, at) {
      for (let t = 0; t < FRAMES; t++) for (let b = 0; b < NMEL; b++) _x[t * NMEL + b] = S[t * NMEL + b] * N.gain[b] + N.shift[b];
      let h = new Float32Array(H);
      for (let t = 0; t < FRAMES; t++) {
        gruStep(N.l0f, _x, t * NMEL, h);
        _m.set(h, t * 2 * H);
      }
      h = new Float32Array(H);
      for (let t = FRAMES - 1; t >= 0; t--) {
        gruStep(N.l0b, _x, t * NMEL, h);
        _m.set(h, t * 2 * H + H);
      }
      // the answer reads the middle frame only, so the second layer stops there from both sides
      h = new Float32Array(H);
      for (let t = 0; t <= MID; t++) gruStep(N.l1f, _m, t * 2 * H, h);
      _top.set(h);
      h = new Float32Array(H);
      for (let t = FRAMES - 1; t >= MID; t--) gruStep(N.l1b, _m, t * 2 * H, h);
      _top.set(h, H);
      let o0 = N.b2[0],
        o1 = N.b2[1];
      for (let i = 0; i < H; i++) {
        let s = N.b1[i];
        for (let j = 0; j < 2 * H; j++) s += N.w1[i * 2 * H + j] * _top[j];
        if (s > 0) {
          o0 += N.w2[i] * s;
          o1 += N.w2[H + i] * s;
        }
      }
      out[at] = o0;
      out[at + 1] = o1;
    }
    /** erf with a relative error under 1.2e-7. */
    function erf(x) {
      const t = 1 / (1 + 0.5 * Math.abs(x)),
        r =
          t *
          Math.exp(
            -x * x -
              1.26551223 +
              t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
          );
      return x >= 0 ? 1 - r : r - 1;
    }
    const gelu = (v) => 0.5 * v * (1 + erf(v / Math.SQRT2));
    /** The score of one beat: the mean of the five merges, each one above its own threshold. */
    function scoreOf(M, G, k, L) {
      let sum = 0;
      const z = new Float64Array(40);
      for (let f = 0; f < N_FOLD; f++) {
        const F = M[f];
        let l0 = 0,
          l1 = 0;
        PAIRS.forEach(([a, b], i) => {
          if (a === f || b === f) {
            l0 += L[2 * i] / 4;
            l1 += L[2 * i + 1] / 4;
          }
        });
        for (let j = 0; j < 20; j++) {
          const v = j < N_GEO ? G[k * N_GEO + j] : j === N_GEO ? Math.min(Math.max(l1, F.lo[0]), F.hi[0]) : Math.min(Math.max(l0, F.lo[1]), F.hi[1]),
            absent = Number.isNaN(v);
          z[j] = absent ? 0 : Math.min(Math.max((v - F.mu[j]) / F.sd[j], -6), 6);
          z[20 + j] = absent ? 1 : 0;
        }
        const a = new Float64Array(32);
        for (let i = 0; i < 32; i++) {
          let s = F.b0[i];
          for (let j = 0; j < 40; j++) s += F.w0[i * 40 + j] * z[j];
          a[i] = gelu(s);
        }
        let o = F.b2;
        for (let i = 0; i < 32; i++) {
          let s = F.b1[i];
          for (let j = 0; j < 32; j++) s += F.w1[i * 32 + j] * a[j];
          o += F.w2[i] * gelu(s);
        }
        sum += o - F.thr;
      }
      return sum / N_FOLD;
    }

    /* ── the beats that need no net ────────────────────────────────────────────────────────────── */
    /* The nets reach the merge only through two numbers, and the merge clips both to a fixed box. So the 18
     measures of a beat give a ceiling of its score over the whole box. A ceiling under 0 means that no
     answer of the nets can make a PVC call, and the nets do not run. This is a bound by interval
     arithmetic, not an estimate: it changes the time and no call. */
    const G_MIN = -0.7517915247,
      G_LOW = -0.17; // the lowest point of gelu, rounded down
    const _z = new Float64Array(40),
      _base = new Float64Array(32),
      _lo = new Float64Array(32),
      _hi = new Float64Array(32);
    function boxCeiling(F, c) {
      for (let i = 0; i < 32; i++) {
        const p = F.w0[i * 40 + N_GEO],
          q = F.w0[i * 40 + N_GEO + 1],
          lo = _base[i] + Math.min(p * c[0], p * c[1]) + Math.min(q * c[2], q * c[3]),
          hi = _base[i] + Math.max(p * c[0], p * c[1]) + Math.max(q * c[2], q * c[3]),
          a = gelu(lo),
          b = gelu(hi);
        _lo[i] = lo <= G_MIN && hi >= G_MIN ? G_LOW : Math.min(a, b);
        _hi[i] = Math.max(a, b);
      }
      let o = F.b2;
      for (let i = 0; i < 32; i++) {
        let lo = F.b1[i],
          hi = lo;
        for (let j = 0; j < 32; j++) {
          const w = F.w1[i * 32 + j];
          lo += w * (w > 0 ? _lo[j] : _hi[j]);
          hi += w * (w > 0 ? _hi[j] : _lo[j]);
        }
        const a = gelu(lo),
          b = gelu(hi),
          w = F.w2[i];
        o += w > 0 ? w * Math.max(a, b) : w * (lo <= G_MIN && hi >= G_MIN ? G_LOW : Math.min(a, b));
      }
      return o;
    }
    /** A number that the score of beat k cannot pass, whatever the nets say. */
    function ceilingOf(M, G, k) {
      let sum = 0;
      for (const F of M) {
        for (let j = 0; j < N_GEO; j++) {
          const v = G[k * N_GEO + j],
            absent = Number.isNaN(v);
          _z[j] = absent ? 0 : Math.min(Math.max((v - F.mu[j]) / F.sd[j], -6), 6);
          _z[20 + j] = absent ? 1 : 0;
        }
        _z[N_GEO] = _z[N_GEO + 1] = _z[38] = _z[39] = 0;
        for (let i = 0; i < 32; i++) {
          _base[i] = F.b0[i];
          for (let j = 0; j < 40; j++) _base[i] += F.w0[i * 40 + j] * _z[j];
        }
        const end = (b, j) => Math.min(Math.max((b - F.mu[N_GEO + j]) / F.sd[N_GEO + j], -6), 6),
          c0 = [end(F.lo[0], 0), end(F.hi[0], 0), end(F.lo[1], 1), end(F.hi[1], 1)],
          cells = [{ c: c0, u: boxCeiling(F, c0) }];
        // split the box with the highest ceiling, until the ceiling is low enough for this fold or the budget ends
        for (let r = 0; r < 60; r++) {
          let t = 0;
          for (let i = 1; i < cells.length; i++) if (cells[i].u > cells[t].u) t = i;
          const { c, u } = cells[t];
          if (u < F.thr - 1) break;
          const p = [...c],
            q = [...c];
          if (c[1] - c[0] > c[3] - c[2]) p[1] = q[0] = (c[0] + c[1]) / 2;
          else p[3] = q[2] = (c[2] + c[3]) / 2;
          cells[t] = { c: p, u: boxCeiling(F, p) };
          cells.push({ c: q, u: boxCeiling(F, q) });
        }
        sum += cells.reduce((m, x) => Math.max(m, x.u), -Infinity) - F.thr;
      }
      return sum / N_FOLD;
    }

    /* ── the refusal ───────────────────────────────────────────────────────────────────────────── */
    /** The share of the 10 s around each beat that no stretch between two normal beats explains. */
    function unexplained(P, R, rr, call, N) {
      const out = new Float64Array(P.length).fill(1);
      if (R.length < 2) return out;
      const C = P.filter((_, i) => call[i]),
        held = [];
      for (let k = 0; k + 1 < R.length; k++) held.push(bisect(C, R[k + 1] + 10, true) > bisect(C, R[k] - 10));
      P.forEach((p, i) => {
        if (Number.isNaN(rr[i])) return;
        const a = Math.max(p - 5 * FS, 0),
          b = Math.min(p + 5 * FS, N);
        let ex = 0;
        for (let k = Math.max(0, bisect(R, a, true) - 1); k + 1 < R.length && R[k] < b; k++) {
          const q = (R[k + 1] - R[k]) / rr[i];
          if (held[k] || (q >= 0.7 && q <= 1.3)) ex += Math.max(Math.min(b, R[k + 1]) - Math.max(a, R[k]), 0);
        }
        out[i] = Math.min(Math.max(1 - ex / Math.max(b - a, 1), 0), 1);
      });
      return out;
    }

    /* ── one recording ─────────────────────────────────────────────────────────────────────────── */
    const LIMITS =
      'Experimental, a candidate and not a diagnosis. On people of another set, it failed: it marked far too many false PVCs. Klopytat met its limits only on the records it was built with, and no blind test ran. It also failed its limit for PVCs inside noise. Later work did not pass its own limits. Read a count as a reason to look at the strips, never as a finding.';
    /** Why the caller cannot read this recording, or null when it can. */
    function refusal(int16, fs, beats) {
      if (Math.abs(fs - FS) > 0.5) return 'rate-not-130-hz';
      if (!netData()) return 'net-not-loaded';
      if (!int16 || !beats || beats.length < 20) return 'too-few-beats';
      return null;
    }
    /* ── both directions ───────────────────────────────────────────────────────────────────────────
       The rule of `tools/direction.py` of Klopytat v0.2.0. A beat of the first list keeps its answer when
       the second list holds the same beat with the same answer. */
    const SAME_BEAT = 13; // samples: two marks at most 100 ms apart are one beat
    /** The partner in `Q` of each beat of `P`, or -1. A beat has one partner at most, the nearest pair first. Both lists ascend. */
    function partners(P, Q) {
      const near = [],
        of = new Int32Array(P.length).fill(-1),
        used = new Uint8Array(Q.length);
      P.forEach((p, i) => {
        for (let j = bisect(Q, p - SAME_BEAT); j < Q.length && Q[j] <= p + SAME_BEAT; j++) near.push([Math.abs(p - Q[j]), p + Q[j], i, j]);
      });
      near.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
      for (const [, , i, j] of near) {
        if (of[i] >= 0 || used[j]) continue;
        of[i] = j;
        used[j] = 1;
      }
      return of;
    }
    /** The answers of `one` that `two` shares. Each other beat gets no answer. */
    function directionRule(one, two) {
      const of = partners(one.P, two.P);
      return one.called.map((c, i) => (of[i] >= 0 && two.called[of[i]] === c ? c : null));
    }
    /** How many beats lost their answer because of the direction: one list answers the beat, and the rule
     * does not. It does not matter which list answers. A beat of `masked` is noise, so it does not count. */
    function lostByDirection(one, two, masked) {
      const of = partners(one.P, two.P),
        ruled = directionRule(one, two),
        has = (c) => c === true || c === false;
      return ruled.filter((c, i) => c === null && !masked[i] && (has(one.called[i]) || (of[i] >= 0 && has(two.called[of[i]])))).length;
    }

    /** Prepare one recording: `int16` in microvolts at 130 Hz, `beats` the sample of each R peak in order.
     * `opts.cuts`: the samples where the array joins the two sides of a dropout; a beat within 5 s of one is refused.
     * `opts.masked`: 1 for each beat in a second that the artifact gate of the page threw out; it is refused too.
     * `opts.opposite`: the beats of the signal with the opposite sign, when the direction is not clear, or null. */
    function start(int16, fs, beats, opts) {
      const why = refusal(int16, fs, beats);
      if (why) return { refused: why };
      const N = int16.length,
        P = Array.from(beats, (v) => Math.max(0, Math.min(N - 1, Math.round(v)))),
        x = Float64Array.from(int16),
        y = resample200(x),
        cuts = Array.from((opts && opts.cuts) || []).sort((p, q) => p - q),
        one = prepare(N, P, x, y, cuts, (opts && opts.masked) || []);
      if (opts && opts.opposite) {
        const Q = Array.from(opts.opposite, (v) => Math.max(0, Math.min(N - 1, Math.round(v))));
        // under 20 beats the caller has no answer, so no beat of the first list has a partner
        one.other = prepare(N, Q.length < 20 ? [] : Q, x, y, cuts, []);
      }
      return one;
    }
    function prepare(N, P, x, y, cuts, masked) {
      return {
        N,
        P,
        masked,
        cuts,
        other: null,
        geo: P.length ? geometry(x, P) : null,
        y,
        score: new Float64Array(P.length).fill(NaN),
        byNets: 0,
        next: 0,
        S: new Float32Array(FRAMES * NMEL),
        L: new Float32Array(2 * N_NET)
      };
    }
    /** Score up to `count` more beats. Returns the share that is done, 0 to 1. */
    function step(st, count) {
      if (st.refused) return 1;
      if (!st.other) return score(st, count);
      if (st.next < st.P.length) score(st, count);
      else score(st.other, count);
      if (count === Infinity) score(st.other, count);
      return (st.next + st.other.next) / (st.P.length + st.other.P.length);
    }
    function score(st, count) {
      if (!st.P.length) return 1;
      const W = nets(),
        end = Math.min(st.P.length, st.next + count);
      for (let k = st.next; k < end; k++) {
        // the score of such a beat stays NaN: it is under 0, and its value is not known
        if (!st.every && ceilingOf(W.merges, st.geo.G, k) < -1e-3) continue;
        st.byNets++;
        spectrum(st.y, Math.round((st.P[k] * 20) / 13), st.S);
        for (let i = 0; i < N_NET; i++) netLogits(W.list[i], st.S, st.L, 2 * i);
        st.score[k] = scoreOf(W.merges, st.geo.G, k, st.L);
      }
      st.next = end;
      return end / st.P.length;
    }
    /** The answer for each beat, and the counts. A refused beat has no answer: `called` is null for it. */
    function finish(st) {
      if (st.refused) return { state: 'refused', reason: st.refused, limits: LIMITS };
      if (st.next < st.P.length || (st.other && st.other.next < st.other.P.length)) return { state: 'running', reason: 'not-finished', limits: LIMITS };
      const alone = answers(st),
        one = { P: st.P, called: alone },
        two = st.other ? { P: st.other.P, called: answers(st.other) } : null,
        called = two ? directionRule(one, two) : alone,
        // null: the direction is clear, so the caller ran one time and compared nothing
        lost = two ? lostByDirection(one, two, st.masked) : null,
        count = (list, f) => list.filter(f).length,
        answered = count(called, (c) => c !== null),
        pvc = count(called, (c) => c === true);
      return {
        state: 'done',
        reason: answered ? null : lost ? 'the-directions-do-not-agree' : 'every-beat-refused',
        called,
        score: st.score,
        beats: st.P.length,
        beatsByNets: st.byNets + (st.other ? st.other.byNets : 0),
        beatsAnswered: answered,
        beatsRefused: st.P.length - answered,
        beatsRefusedByDirection: lost,
        nPVC: answered ? pvc : null,
        pvcBurden: answered ? +((100 * pvc) / answered).toFixed(2) : null,
        limits: LIMITS
      };
    }
    /** The answer for each beat of one list: PVC true, not PVC false, refused null. */
    function answers(st) {
      if (!st.P.length) return [];
      const M = nets().merges,
        lim = M.reduce((s, m) => s + m.lim, 0) / N_FOLD,
        raw = Array.from(st.score, (v) => v > 0),
        un = unexplained(st.P, st.geo.normal, st.geo.rr, raw, st.N),
        joined = (p) => {
          const k = bisect(st.cuts, p - 5 * FS);
          return k < st.cuts.length && st.cuts[k] <= p + 5 * FS;
        };
      return raw.map((c, i) => (un[i] > lim || st.masked[i] || joined(st.P[i]) ? null : c));
    }
    /** All of it in one call, for a tool or a test. */
    function call(int16, fs, beats, every, opts) {
      const st = start(int16, fs, beats, opts);
      if (!st.refused) st.every = !!every; // run the nets on every beat, for a test of the ceiling
      if (st.other) st.other.every = !!every;
      step(st, Infinity);
      return finish(st);
    }
    global.ECGKlopytat = {
      VERSION: 'plan-15-T-run-3',
      LIMITS,
      refusal,
      netData,
      start,
      step,
      finish,
      call,
      _: { geometry, unexplained, resample200, spectrum, nets, netLogits, ceilingOf, partners, directionRule, lostByDirection }
    };
  }
  klopytat(host);

  /** The code of the worker: it answers one recording, and it reports the share that is done. */
  function serve(self) {
    self.onmessage = (e) => {
      const K = self.ECGKlopytat;
      try {
        K.net = e.data.net;
        const st = K.start(e.data.int16, e.data.fs, e.data.beats, e.data.opts);
        let done = 0;
        self.postMessage({ share: 0 });
        while (done < 1) {
          done = K.step(st, 200);
          self.postMessage({ share: done });
        }
        self.postMessage({ out: K.finish(st) });
      } catch (err) {
        self.postMessage({ error: String((err && err.message) || err) });
      }
    };
  }
  /** Run the caller off the page. `onShare(0..1)` reports. Resolves with the answer of `finish`, never rejects. */
  host.ECGKlopytat.run = function (int16, fs, beats, opts, onShare) {
    const K = host.ECGKlopytat,
      no = (state, reason) => ({ state, reason, limits: K.LIMITS });
    const why = K.refusal(int16, fs, beats);
    if (why) return Promise.resolve(no('refused', why));
    return new Promise((resolve) => {
      let w = null,
        url = null;
      const end = (o) => {
        if (w) w.terminate();
        if (url) URL.revokeObjectURL(url);
        resolve(o);
      };
      try {
        url = URL.createObjectURL(new Blob(['(' + klopytat + ')(self);(' + serve + ')(self);'], { type: 'application/javascript' }));
        w = new Worker(url);
        w.onmessage = (e) => {
          if (e.data.out) end(e.data.out);
          else if (e.data.error) end(no('failed', e.data.error));
          else if (onShare) onShare(e.data.share);
        };
        w.onerror = () => end(no('failed', 'worker-error'));
        w.postMessage({ int16, fs, beats: Array.from(beats), opts, net: K.netData() });
      } catch (err) {
        end(no('failed', String((err && err.message) || err)));
      }
    });
  };
})(window);
