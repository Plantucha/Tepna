/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   hrv-confound-analysis.js — runs the age×apnea HRV-confound simulation.
   Generates N synthetic patients, measures rMSSD per night via the REAL PulseDex
   harness (cohort-harness.html?node=pulsedex), then quantifies the age confound
   in a single-metric HRV screen and the recovery from an age-adjustment.
   ════════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  var PTS = []; // {id, age, ahi, rmssd, sev, cpap} — `id` is the patient (the generator seed)
  /* ∅ A job that THREW posts `{ type:'done', error }` with no `result` (cohort-worker.js), and this
     page advanced `pdone` and the progress bar over it, so the run finished as `done · N nights`
     over a population quietly smaller than `N` with nothing beside it. Failed jobs are reduced
     COVERAGE, so they are ANNOTATED, not refused (CLAUDE.md §∅, owner ruling 2026-09-17). Same
     remedy as `qrs-yield-analysis.js`'s `JOB_ERRORS`. The array rides the checkpoint, so a resumed
     run reports the failures of the WHOLE population its rows came from, not just this session's. */
  var JOB_ERRORS = [];
  var pend = new Map(),
    seq = 1;

  /* The annotation every status line carries: a run that lost jobs says so beside its N, and names
     the first reason a reader can act on. Silent when nothing failed. */
  function jobNote() {
    return JOB_ERRORS.length ? ' · ' + JOB_ERRORS.length + ' job(s) FAILED and contributed no patient — first: ' + JOB_ERRORS[0] : '';
  }

  function $(id) {
    return document.getElementById(id);
  }
  function setStatus(t, c) {
    var e = $('status');
    e.textContent = t;
    e.className = 'pill ' + (c || 'idle');
  }
  function setProg(f) {
    $('progBar').style.width = (f * 100).toFixed(1) + '%';
  }

  // ── PulseDex WORKER POOL: K real Web Workers (cohort-worker.js, kind 'rrgluco').
  //   Each worker GENERATES and SCORES its patient off the main thread (cohort-gen + real
  //   pulsedex-dsp), so this is TRUE multicore — wall-clock ≈ serial / cores. (A same-origin
  //   iframe pool does NOT help: same-origin iframes share the one main thread.) Results are
  //   order-invariant (regression / ROC over the full set) → identical to serial; only PTS
  //   push order differs. Worker 'done' messages route by reqId through the shared pend map.
  var pool = [];
  /* A worker that fails. The page showed "worker boot failed" and no cause. A worker whose script
     throws (or does not load) posts no `ready`, so its boot waited for the full limit and its error
     went nowhere. Each worker now has an `onerror`: the error ends the boot of that worker at once
     and stays on its record as the reason. `bootCause` gives the reason of a pool with no ready
     worker: the first error that a worker gave, else the fact that no worker answered in time.
     AFTER the boot the same handler ends the open job of that worker at once, with the error as the
     reason of the job (before, the job waited for its 120 s limit and ended as `timeout`). It leaves
     `ready` alone there: an uncaught error does not end a worker, and a pool that boots one time
     only would lose the worker until a reload. */
  var BOOT_LIMIT_MS = 15000;
  function workerErr(e) {
    var where = e && e.filename ? ' (' + e.filename + (e.lineno ? ':' + e.lineno : '') + ')' : '';
    return 'worker error: ' + ((e && e.message) || 'no message') + where;
  }
  function workerFailed(rec, e) {
    if (rec._res) {
      rec.ready = false;
      rec.err = workerErr(e);
      rec._res();
      rec._res = null;
      return;
    }
    var p = rec.job != null ? pend.get(rec.job) : null;
    if (p) {
      pend.delete(rec.job);
      rec.job = null;
      p({ error: workerErr(e) });
    }
  }
  function bootCause(recs) {
    for (var i = 0; i < recs.length; i++) if (recs[i].err) return String(recs[i].err);
    return recs.length ? 'no worker answered in ' + BOOT_LIMIT_MS / 1000 + ' s' : 'no worker started';
  }
  function bootPool(K) {
    pool = [];
    var readies = [];
    for (var i = 0; i < K; i++) {
      (function () {
        var w = new Worker('cohort-worker.js');
        var rec = { w: w, ready: false, err: null, job: null, _res: null };
        pool.push(rec);
        readies.push(
          new Promise(function (res) {
            rec._res = res;
          })
        );
        w.onmessage = function (ev) {
          var m = ev.data || {};
          if (m.type === 'ready') {
            rec.ready = !m.err;
            rec.err = m.err || null;
            if (rec._res) {
              rec._res();
              rec._res = null;
            }
            return;
          }
          if (m.type === 'done') {
            var p = pend.get(m.reqId);
            if (p) {
              pend.delete(m.reqId);
              p(m);
            }
          }
        };
        w.onerror = function (e) {
          workerFailed(rec, e);
        };
        w.postMessage({ type: 'init', kind: 'pulse' });
      })();
    }
    return Promise.race([
      Promise.all(readies),
      new Promise(function (r) {
        setTimeout(r, BOOT_LIMIT_MS);
      })
    ]);
  }
  function runSeed(rec, seed) {
    return new Promise(function (resolve) {
      var id = seq++;
      pend.set(id, resolve);
      rec.job = id; // the open job of this worker: `workerFailed` ends it when the worker gives an error
      rec.w.postMessage({ type: 'job', reqId: id, seed: seed });
      setTimeout(function () {
        if (pend.has(id)) {
          pend.delete(id);
          resolve({ error: 'timeout' });
        }
      }, 120000);
    });
  }

  // ── stats helpers ──
  function mean(a) {
    return a.length
      ? a.reduce(function (x, y) {
          return x + y;
        }, 0) / a.length
      : null;
  }
  // ols · olsFit · roc single-sourced in analysis-stats.js (TEST-COVERAGE-ANALYSIS 2026-07-15) —
  // known-answer tested in dex-tests.js. Aliased so call sites are untouched; behavior is identical.
  var ols = AnalysisStats.ols;
  // ── matrix OLS with full inference (β, SE, t, p, 95% CI) — single-sourced in analysis-stats.js
  //    (with the invMat and t-curve helpers); known-answer tested in dex-tests.js. Aliased below. ──
  function pearson(a, b) {
    var n = a.length,
      ma = mean(a),
      mb = mean(b),
      sab = 0,
      saa = 0,
      sbb = 0;
    for (var i = 0; i < n; i++) {
      var da = a[i] - ma,
        db = b[i] - mb;
      sab += da * db;
      saa += da * da;
      sbb += db * db;
    }
    /* ∅ Zero variance on either side leaves the correlation UNDEFINED, not 0. A published 0 reads
       as a measured absence of association, which is the one thing this data cannot say. */
    return saa && sbb ? sab / Math.sqrt(saa * sbb) : null;
  }
  // multiple OLS: y ~ design rows (incl. intercept col). Returns coefficients + inference.
  var olsFit = AnalysisStats.olsFit;
  // ROC from scores where HIGHER score = more suspicious; label = positive class bool
  var roc = AnalysisStats.roc;

  // ── durable checkpoint (IndexedDB) ──────────────────────────────────────────
  //   A long run lives in page memory; ANY preview refresh (incl. a file write that
  //   reloads the tab) wipes it. We persist {ver,N,work,pts} every ~256 patients,
  //   and AUTO-RESUME on load if a recent compatible checkpoint exists — so an accidental
  //   reload continues instead of restarting from zero. (Mirrors cohort-runner's IDB resume.)
  function idbOpen() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open('hrvconf_ckpt', 1);
      r.onupgradeneeded = function () {
        r.result.createObjectStore('s');
      };
      r.onsuccess = function () {
        res(r.result);
      };
      r.onerror = function () {
        rej(r.error);
      };
    });
  }
  async function ckptSave(o) {
    try {
      // Copy NOW. The lanes add results while the database opens, and a later copy would hold a
      // patient's rows together with a work state that still lists that patient as open.
      o = structuredClone(o);
      var db = await idbOpen();
      await new Promise(function (res, rej) {
        var tx = db.transaction('s', 'readwrite');
        tx.objectStore('s').put(o, 'run');
        tx.oncomplete = res;
        tx.onerror = function () {
          rej(tx.error);
        };
      });
      db.close();
    } catch {}
  }
  async function ckptLoad() {
    try {
      var db = await idbOpen();
      var o = await new Promise(function (res, rej) {
        var tx = db.transaction('s', 'readonly');
        var rq = tx.objectStore('s').get('run');
        rq.onsuccess = function () {
          res(rq.result);
        };
        rq.onerror = function () {
          rej(rq.error);
        };
      });
      db.close();
      return o;
    } catch {
      return null;
    }
  }
  async function ckptClear() {
    try {
      var db = await idbOpen();
      await new Promise(function (res) {
        var tx = db.transaction('s', 'readwrite');
        tx.objectStore('s').delete('run');
        tx.oncomplete = res;
      });
      db.close();
    } catch {}
  }
  function genVer() {
    return (window.CohortGen && CohortGen.VERSION) || '?';
  }

  // ── single-instance lock (localStorage heartbeat) ───────────────────────────
  //   Several page instances can exist at once (agent preview + user tab + a reload).
  //   Without a lock, each would auto-resume the SAME checkpoint → duplicate competing
  //   runs. A heartbeat lock lets exactly ONE instance run; others defer and retry once
  //   the holder's heartbeat goes stale (e.g. its tab was closed/refreshed).
  var RUN_ID = Math.random().toString(36).slice(2);
  function lockFresh() {
    try {
      var l = JSON.parse(localStorage.getItem('hrvconf_lock') || 'null');
      return l && Date.now() - l.ts < 6000 ? l : null;
    } catch {
      return null;
    }
  }
  function lockHeldByOther() {
    var l = lockFresh();
    return !!(l && l.id !== RUN_ID);
  }
  function lockBeat() {
    try {
      localStorage.setItem('hrvconf_lock', JSON.stringify({ id: RUN_ID, ts: Date.now() }));
    } catch {}
  }
  function lockRelease() {
    try {
      var l = lockFresh();
      if (l && l.id === RUN_ID) localStorage.removeItem('hrvconf_lock');
    } catch {}
  }

  // ── run ──
  async function run(resumeCk) {
    if (lockHeldByOther()) {
      setStatus('another tab/instance is running this cohort — not duplicating', 'idle');
      $('run').disabled = false;
      return;
    }
    var hb = runBegin();
    try {
      await runLocked(resumeCk);
    } catch (e) {
      runFailed(e);
    } finally {
      runEnd(hb);
    }
  }
  /* An error stops the run, and the page says so. Without this the status line kept its last
     progress text, so a stopped run read as a slow one. A stopped run also shows no result: the
     rows are those of a part of this run, and the result on the page was that of the run before
     it, so the downloads gave two different runs. The count tile reads a dash, because a partial
     count is not the count of a run. */
  function runFailed(e) {
    setStatus('run stopped by an error: ' + (e && e.message ? e.message : String(e)), 'idle');
    clearResult();
    $('hN').textContent = '—';
    ['dlCsv', 'dlStats', 'dlFig'].forEach(function (id) {
      $(id).disabled = true;
    });
  }
  /* The start and the end of a run. `run` calls `runEnd` in a `finally`, so each way out of a run
     (the worker boot stop, an error in a lane, an error in a figure, the normal end) stops the
     heartbeat, gives the lock back and frees the run button. Before, only the normal end did. */
  function runBegin() {
    lockBeat();
    $('run').disabled = true;
    /* A run starts with no result and no download. Before, after a first run the three download
       buttons stayed live during the second: the table download gave the rows that were ready, and
       the statistics download gave the result of the first run, with no mark. The end of the run
       sets the result and the buttons again. */
    clearResult();
    ['dlCsv', 'dlStats', 'dlFig'].forEach(function (id) {
      $(id).disabled = true;
    });
    return setInterval(lockBeat, 2000);
  }
  function runEnd(hb) {
    clearInterval(hb);
    lockRelease();
    $('run').disabled = false;
    if ($('cancel')) $('cancel').style.display = 'none';
  }
  /* How the last run ended: `{ cancelled, total, finished }`. `total` is the count of patients the
     run asked for, and `finished` the count with an answer. null until a run ends. The same three
     names as `nights-icc-analysis.js`. */
  var RUN = null;
  function setRun(r) {
    RUN = r;
  }
  async function runLocked(resumeCk) {
    CANCEL = false;
    setRun(null);
    if ($('cancel')) {
      $('cancel').style.display = '';
      $('cancel').disabled = false;
    }
    var K = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
    setStatus('booting ' + K + '× worker realms…', 'run');
    setProg(0);
    if (!pool.length) await bootPool(K);
    var rdy = pool.filter(function (r) {
      return r.ready;
    });
    if (!rdy.length) {
      setStatus('worker boot failed — ' + bootCause(pool), 'idle');
      return;
    }
    var ver = genVer();
    var N = Math.max(50, Math.min(100000, +$('nIn').value || 250));
    // resume from a compatible checkpoint, else start fresh
    var savedWork = null;
    if (resumeCk && resumeCk.ver === ver && resumeCk.N === N && AnalysisStats.workLeft(resumeCk.work) > 0 && resumeCk.work.total === N && Array.isArray(resumeCk.pts) && ptsHaveIds(resumeCk.pts)) {
      PTS = resumeCk.pts;
      savedWork = resumeCk.work;
      JOB_ERRORS = Array.isArray(resumeCk.jobErrors) ? resumeCk.jobErrors : [];
      setStatus('resuming ' + (N - AnalysisStats.workLeft(savedWork)) + '/' + N + ' (' + PTS.length + ' nights so far)…', 'run');
    } else {
      PTS = [];
      JOB_ERRORS = [];
      await ckptClear();
    }
    // PARALLEL: each worker generates + scores a whole patient off the main thread; K lanes
    // pull seeds. Per-night {age, ahi, rmssd, cpap} is joined from result.meta + result.pulse.
    var work = AnalysisStats.workQueue(N, savedWork),
      pdone = 0,
      t0 = performance.now(),
      lastRate = 0;
    function fmtETA(sec) {
      if (!isFinite(sec) || sec < 0) return '—';
      var m = Math.floor(sec / 60),
        s = Math.round(sec % 60);
      return m ? m + 'm' + (s < 10 ? '0' : '') + s + 's' : s + 's';
    }
    async function lane(rec) {
      while (!CANCEL) {
        var seed = work.take();
        if (seed == null) return;
        var m = await runSeed(rec, seed);
        work.done(seed);
        pdone++;
        if (m && m.error) JOB_ERRORS.push(String(m.error));
        if (m && m.result) {
          var res = m.result,
            prof = res.meta && res.meta.profile,
            age = prof ? prof.age : null;
          var gtN = {};
          ((res.meta && res.meta.groundTruth && res.meta.groundTruth.nights) || []).forEach(function (gn) {
            gtN[gn.n] = gn;
          });
          (res.pulse || []).forEach(function (pp) {
            var ps = pp.score || pp;
            if (!ps || ps.rmssd == null || !isFinite(ps.rmssd)) return;
            var gn = gtN[ps.n];
            if (!gn) return;
            /* ∅ A night with no ground-truth AHI keeps a null. It stays in the list, so the CSV shows
               it, and `knownOf` keeps it out of every figure and number. */
            var ahi = has(gn.ahiTruth) ? gn.ahiTruth : null;
            PTS.push({ id: seed, age: age, ahi: ahi, rmssd: ps.rmssd, sev: sevOf(ahi), cpap: !!gn.cpap });
          });
        }
        var totalDone = work.nDone();
        if (pdone % 8 === 0 || totalDone === N) {
          var el = (performance.now() - t0) / 1000;
          lastRate = pdone / el;
          setProg(totalDone / N);
          setStatus('patient ' + totalDone + '/' + N + ' · ' + rdy.length + '× · ' + lastRate.toFixed(0) + ' pt/s' + jobNote() + ' · ETA ' + fmtETA((N - totalDone) / (lastRate || 1)), 'run');
          await new Promise(function (r) {
            setTimeout(r, 0);
          });
        }
        // periodic durable checkpoint (fire-and-forget; throttled)
        if (pdone % 256 === 0) ckptSave({ ver: ver, N: N, work: work.state(), pts: PTS, jobErrors: JOB_ERRORS, savedAt: Date.now() });
      }
    }
    /* One lane with an error stops the other lanes, and the run waits for them. A lane that kept
       its patient after the lock was free would add rows to the next run. */
    var laneErr = null;
    await Promise.all(
      rdy.map(function (rec) {
        return lane(rec).catch(function (e) {
          if (!laneErr) laneErr = e;
          CANCEL = true;
        });
      })
    );
    if (laneErr) throw laneErr;
    var elapsed = (performance.now() - t0) / 1000;
    if (!CANCEL) await ckptClear();
    else ckptSave({ ver: ver, N: N, work: work.state(), pts: PTS, jobErrors: JOB_ERRORS, savedAt: Date.now() });
    try {
      localStorage.setItem('hrvconf_ptPerSec', String(pdone / Math.max(0.001, elapsed)));
    } catch {}
    setProg(1);
    if ($('cancel')) $('cancel').style.display = 'none';
    setStatus(
      (CANCEL ? 'cancelled — partial · ' : 'done · ') +
        PTS.length +
        ' nights · ' +
        work.nDone() +
        ' pt in ' +
        fmtETA(elapsed) +
        ' (' +
        (pdone / Math.max(0.001, elapsed)).toFixed(0) +
        ' pt/s)' +
        jobNote(),
      CANCEL || JOB_ERRORS.length ? 'idle' : 'done'
    );
    try {
      updEta();
    } catch {}
    setRun({ cancelled: CANCEL, total: N, finished: work.nDone() });
    showRun();
  }
  /* The end of a run shows THIS run. A run with fewer than 8 nights has no analysis, so it removes
     the result of the run before it: the tiles, the tables, the figures and the published object.
     Before, the page kept the last result under the status line of the new run. */
  function showRun() {
    var enough = knownOf(PTS).known.length >= 8;
    if (enough) analyze();
    else clearResult();
    ['dlCsv', 'dlStats', 'dlFig'].forEach(function (id) {
      $(id).disabled = !enough;
    });
  }
  function clearResult() {
    RESULT = null;
    try {
      window.HRV_CONFOUND = null;
    } catch {}
    $('hN').textContent = String(PTS.length);
    ['hAge', 'hAhi', 'hInter'].forEach(function (id) {
      $(id).textContent = '—';
    });
    $('hInter').style.color = '';
    ['regOut', 'ageLegend', 'ahiLegend', 'rocLegend'].forEach(function (id) {
      $(id).textContent = '';
    });
    ['hAuc', 'rocTag'].forEach(function (id) {
      $(id).textContent = '—';
    });
    ['vsAge', 'vsAhi', 'roc'].forEach(function (id) {
      var cv = $(id);
      clearC(cv.getContext('2d'), cv.width, cv.height);
    });
  }
  // auto-resume a recent (<20 min) compatible checkpoint after an accidental reload.
  // Honors the single-instance lock: if another instance is actively running, defer and
  // re-check, so a refresh that spawns two instances still ends up with exactly one runner.
  (function () {
    async function tryResume() {
      try {
        var ck = await ckptLoad();
        if (!(ck && ck.ver === genVer() && AnalysisStats.workLeft(ck.work) > 0 && ck.savedAt > 0 && Date.now() - ck.savedAt < 20 * 60000)) return;
        if (lockHeldByOther()) {
          setStatus('another instance running ' + (ck.N - AnalysisStats.workLeft(ck.work)) + '/' + ck.N + '… (watching)', 'run');
          setTimeout(tryResume, 5000 + Math.random() * 2000);
          return;
        }
        if ($('nIn')) $('nIn').value = ck.N;
        setStatus('resuming previous run ' + (ck.N - AnalysisStats.workLeft(ck.work)) + '/' + ck.N + '…', 'run');
        run(ck);
      } catch {}
    }
    tryResume();
  })();
  /* A checkpoint written before the rows held the patient cannot give a standard error by patient,
     so it is not resumed: the run starts again. */
  function ptsHaveIds(pts) {
    for (var i = 0; i < pts.length; i++) if (!pts[i] || AnalysisStats.clusterIdAbsent(pts[i].id)) return false;
    return true;
  }
  function has(v) {
    return typeof v === 'number' && isFinite(v);
  }
  /* The severity band of an AHI; null when there is no AHI. `null < 5` is true, so an absent AHI was
     the band "none", and an absent field was "severe". */
  function sevOf(a) {
    if (!has(a)) return null;
    return a < 5 ? 'none' : a < 15 ? 'mild' : a < 30 ? 'mod' : 'severe';
  }

  function fmtP(p) {
    return p == null ? '—' : p < 0.001 ? '<0.001' : p.toFixed(3);
  }
  function star(p) {
    return p == null ? '' : p < 0.001 ? '***' : p < 0.01 ? '**' : p < 0.05 ? '*' : 'n.s.';
  }
  var RESULT = null;
  function inferenceWhy(reason) {
    return reason === 'exact-fit'
      ? 'the model fits every night exactly, so there is no residual to test against.'
      : reason === 'too-few-clusters'
        ? 'too few patients for a standard error by patient.'
        : reason === 'one-cluster-term'
          ? 'one patient alone sets a part of this term, so its spread between patients has no estimate.'
          : reason === 'term-df-out-of-range'
            ? 'the arithmetic gives no usable number of independent patients for this term.'
            : reason === 'cluster-id-absent' || reason === 'cluster-ids-mismatch'
              ? 'a night carries no patient id, so no standard error by patient exists.'
              : 'no standard error by patient (' + (reason || 'no reason given') + ').';
  }
  /* PRF-1 (Shrike 339) · a patient with no profile age has no place on an age axis. JavaScript reads a
     null age as 0 in a mean, a design column and a reference line, so every age term runs over the
     patients WITH an age, and the page and the result name how many it left out. */
  function agedOf(pts) {
    var aged = pts.filter(function (p) {
      return p.age != null && isFinite(p.age);
    });
    return { aged: aged, ageAbsentN: pts.length - aged.length };
  }
  /* ∅ A night with no ground-truth AHI has no place in a model of the AHI, in the healthy reference
     or in a ROC of the AHI. JavaScript reads a null AHI as 0, so such a night was a healthy night.
     Every number and figure takes the nights WITH an AHI, and the page and the result count the others. */
  function knownOf(pts) {
    var known = pts.filter(function (p) {
      return has(p.ahi);
    });
    return { known: known, ahiAbsentN: pts.length - known.length };
  }
  /* THERAPY IS A THIRD CAUSE (audit 17, board #29270). The generator gives CPAP to a part of the
     persons, and a night on CPAP gets a higher rMSSD beside its lower AHI. Without a term for it, the
     AHI slope took that gain as its own, and the healthy reference held treated persons.
     The rule is by person: one night on CPAP makes the person treated. A row with no id stands for itself. */
  function treatedPersons(pts) {
    var ids = new Set();
    pts.forEach(function (p) {
      if (p.cpap && !AnalysisStats.clusterIdAbsent(p.id)) ids.add(p.id);
    });
    return function (p) {
      return !!p.cpap || ids.has(p.id);
    };
  }
  function analyze() {
    var KN = knownOf(PTS),
      ALL = KN.known,
      ahiAbsentN = KN.ahiAbsentN;
    var n = ALL.length;
    var AG = agedOf(ALL),
      AGED = AG.aged,
      ageAbsentN = AG.ageAbsentN;
    $('hN').textContent = n + (ageAbsentN ? ' (' + ageAbsentN + ' without an age)' : '') + (ahiAbsentN ? ' · ' + ahiAbsentN + ' night(s) without an AHI left out' : '');
    if (!n) return;
    var ages = AGED.map(function (p) {
        return p.age;
      }),
      ahis = AGED.map(function (p) {
        return p.ahi;
      }),
      ys = AGED.map(function (p) {
        return p.rmssd;
      });
    var mAge = mean(ages),
      mAhi = mean(ahis);

    // FULL-COHORT interaction model: rMSSD ~ b0 + b1·age + b2·AHI + b3·(age×AHI) + b4·CPAP.
    // Predictors mean-centred so the interaction is low-collinearity and the main
    // effects read at the cohort mean. CPAP is a 0/1 column (1 = a night on therapy).
    // This keeps all N — the effect-modification
    // question is answered by ONE coefficient (b3), not fragile age-stratified subgroups.
    /* A cohort with no night on CPAP, or with each night on CPAP, cannot separate the term from the
       intercept: the design is singular. The term is then left out, and the result says why. */
    var nCpap = AGED.filter(function (p) {
      return p.cpap;
    }).length;
    var cpapOmitted = nCpap === 0 ? 'no-night-on-cpap' : nCpap === AGED.length ? 'every-night-on-cpap' : null;
    var X = AGED.map(function (p) {
      var a = p.age - mAge,
        b = p.ahi - mAhi;
      return cpapOmitted ? [1, a, b, a * b] : [1, a, b, a * b, p.cpap ? 1 : 0];
    });
    /* The rows are nights and the unit is the patient: the standard error, t, p and interval count
       patients (STAT-L1, board #19410). A row with no patient id refuses the inference by name. */
    var fit = olsFit(ys, X, {
      clusters: AGED.map(function (p) {
        return p.id;
      })
    });
    var rAA = pearson(ages, ahis);

    var perDecade = fit ? fit.beta[1] * 10 : null; // ms / decade of age
    var per10 = fit ? fit.beta[2] * 10 : null; // ms / 10 AHI
    var interScale = fit ? fit.beta[3] * 100 : null; // Δ(per-10-AHI apnea slope) per decade
    var interP = fit ? fit.p[3] : null;
    var cpapMs = fit && !cpapOmitted ? fit.beta[4] : null; // ms on a night with CPAP, at the same age and AHI

    $('hAge').textContent = perDecade != null ? perDecade.toFixed(1) + ' ms' : '—';
    $('hAhi').textContent = per10 != null ? per10.toFixed(1) + ' ms' : '—';
    var hI = $('hInter');
    hI.textContent = interP != null ? star(interP) : '—';
    // No colour when the test did not run: green said "no interaction" for a test with no p-value.
    hI.style.color = interP == null ? '' : interP < 0.05 ? 'var(--amber)' : 'var(--green)';

    if (fit) {
      var labels = [
        cpapOmitted ? 'Intercept — rMSSD at mean age & AHI' : 'Intercept — rMSSD at mean age & AHI, no CPAP',
        'age — per year (at mean AHI)',
        'AHI — per event/h (at mean age)',
        'age × AHI — effect modification',
        'CPAP — a night on therapy (same age & AHI)'
      ];
      var html = '<table><thead><tr><th>Term</th><th class="num">β</th><th class="num">95% CI</th><th class="num">t</th><th class="num">p</th></tr></thead><tbody>';
      for (var j = 0; j < fit.beta.length; j++) {
        html +=
          '<tr' +
          (j === 3 ? ' style="color:var(--amber)"' : '') +
          '><td>' +
          labels[j] +
          (fit.termReason[j] ? '<div class="muted" style="font-size:11px">not tested: ' + inferenceWhy(fit.termReason[j]) + '</div>' : '') +
          '</td>' +
          '<td class="num">' +
          fit.beta[j].toFixed(3) +
          '</td>' +
          '<td class="num">' +
          (fit.ci[j] ? '[' + fit.ci[j][0].toFixed(3) + ', ' + fit.ci[j][1].toFixed(3) + ']' : '—') +
          '</td>' +
          '<td class="num">' +
          AnalysisStats.showFixed(fit.t[j], 2) +
          '</td>' +
          '<td class="num">' +
          fmtP(fit.p[j]) +
          ' ' +
          star(fit.p[j]) +
          '</td></tr>';
      }
      html += '</tbody></table>';
      var verdict =
        interP == null
          ? 'Interaction <b>not tested</b>: ' + inferenceWhy(fit.termReason[3])
          : interP < 0.05
            ? 'Interaction <b>significant</b>: apnea’s HRV suppression <b>changes with age</b> — a single adjustment is insufficient and age-stratified thresholds are warranted.'
            : 'Interaction <b>not significant</b>: apnea suppresses rMSSD by the same amount at every age (an <b>additive</b> confound). A single linear age-adjustment de-confounds the entire cohort — <b>no age-stratified subgroups required</b>, so full N is retained and small-cell fragility is avoided.';
      html +=
        '<div class="muted" style="margin-top:10px;font-size:11.5px;line-height:1.65">' +
        'Full cohort, n = ' +
        fit.n +
        ' nights of ' +
        (fit.nClusters != null ? fit.nClusters : '—') +
        ' patients' +
        (ageAbsentN ? ' (' + ageAbsentN + ' without an age left out)' : '') +
        ' · R² = ' +
        AnalysisStats.showFixed(fit.r2, 3) +
        ' (adj ' +
        AnalysisStats.showFixed(fit.adjR2, 3) +
        ') · residual df = ' +
        fit.df +
        ' · SE, t, p and 95% CI by patient (cluster sandwich, CR2; Student t with ' +
        (fit.dfTerm ? AnalysisStats.showFixed(fit.dfTerm[3], 0) : '—') +
        ' df for the interaction).<br>' +
        'Mean-centred predictors; r(age, AHI) = ' +
        /* ∅ `pearson` refuses on zero variance, so this reads the refusal instead of throwing. */
        (rAA != null ? rAA.toFixed(2) : 'not measured') +
        ' (both retained — partial, not marginal, effects).<br>' +
        'Scaled: <span style="color:var(--blue)">' +
        perDecade.toFixed(1) +
        ' ms / decade</span> · ' +
        '<span style="color:var(--red)">' +
        per10.toFixed(1) +
        ' ms / 10 AHI</span> · ' +
        'interaction <span style="color:var(--amber)">' +
        (interScale >= 0 ? '+' : '') +
        interScale.toFixed(1) +
        ' ms / (decade × 10 AHI), p = ' +
        fmtP(interP) +
        '</span>.<br>' +
        (cpapOmitted
          ? 'CPAP is <b>not in the model</b>: ' + (nCpap ? 'each night' : 'no night') + ' of this run is on therapy.<br>'
          : 'CPAP term from ' + nCpap + ' nights on therapy. The age reference uses only persons with no CPAP night.<br>') +
        verdict +
        '</div>';
      $('regOut').innerHTML = html;
    } else $('regOut').textContent = 'insufficient data';

    // healthy (AHI<5) age reference for the age-adjusted screen, from persons with no night on CPAP:
    // an AHI under 5 on therapy is a treated person, and the therapy itself moves rMSSD
    var isTreated = treatedPersons(PTS);
    var lowAhi = AGED.filter(function (p) {
      return p.ahi < 5;
    });
    var healthy = lowAhi.filter(function (p) {
      return !isTreated(p);
    });
    var ref = ols(
      healthy.map(function (p) {
        return p.age;
      }),
      healthy.map(function (p) {
        return p.rmssd;
      })
    );
    /* ∅ With NO healthy arm there is no age reference to adjust against. The fallback was the
       cohort mean of `ys`, which makes every residual the raw value shifted by one constant: the
       ROC is then IDENTICAL to the raw ROC, and the page reported an adjusted AUC that had adjusted
       for nothing. An absent reference refuses, and the adjusted arm reports the refusal. */
    var expectedFor = function (age) {
      return ref ? ref.slope * age + ref.intercept : null;
    };

    // ROC — full-N threshold sweep (NOT subgroups): raw rMSSD vs age-adjusted residual
    var pos = ALL.map(function (p) {
      return p.ahi >= 15;
    });
    var rawScore = ALL.map(function (p) {
      return -p.rmssd;
    });
    var adjRefused = !ref;
    // the adjusted arm scores only the patients with an age; the raw arm never read age and keeps all n
    var adjPos = AGED.map(function (p) {
      return p.ahi >= 15;
    });
    var adjScore = AGED.map(function (p) {
      var e = expectedFor(p.age);
      return e == null ? null : -(p.rmssd - e);
    });
    var rRaw = roc(rawScore, pos),
      rAdj = adjRefused ? { auc: null, pts: [] } : roc(adjScore, adjPos);
    /* A comparison takes the same nights on both sides. The raw AUC of all nights stood beside the
       adjusted AUC of the nights with an age, so a part of the difference was the other nights.
       `rRawAged` is the raw screen on the nights of the adjusted arm; with an age on each night it
       is `rRaw`. The tile, the tag and the figure compare `rCmp` with the adjusted arm. */
    var rRawAged = ageAbsentN
      ? roc(
          AGED.map(function (p) {
            return -p.rmssd;
          }),
          adjPos
        )
      : rRaw;
    var rCmp = adjRefused ? rRaw : rRawAged;
    $('hAuc').textContent = (rCmp.auc != null ? rCmp.auc.toFixed(2) : '—') + ' → ' + (rAdj.auc != null ? rAdj.auc.toFixed(2) : '—');
    $('rocTag').textContent = 'AUC ' + (rCmp.auc != null ? rCmp.auc.toFixed(2) : '—') + '→' + (rAdj.auc != null ? rAdj.auc.toFixed(2) : '—');

    // secondary (export only): raw-screen quartile misattribution — a full-sample quantity
    var sorted = ALL.slice().sort(function (a, b) {
      return a.rmssd - b.rmssd;
    });
    var flagged = sorted.slice(0, Math.round(n * 0.25));
    var falseOld = flagged.filter(function (p) {
      return p.ahi < 5;
    });
    var misattr = flagged.length ? falseOld.length / flagged.length : null;

    RESULT = {
      n: n,
      nAged: AGED.length,
      ageAbsentN: ageAbsentN,
      ahiAbsentN: ahiAbsentN,
      cancelled: RUN ? RUN.cancelled : null,
      total: RUN ? RUN.total : null,
      finished: RUN ? RUN.finished : null,
      jobErrors: JOB_ERRORS.length,
      jobErrorFirst: JOB_ERRORS.length ? String(JOB_ERRORS[0]) : null,
      model: fit
        ? {
            terms: ['intercept', 'age', 'ahi', 'age_x_ahi'].concat(cpapOmitted ? [] : ['cpap']),
            beta: fit.beta,
            se: fit.se,
            t: fit.t,
            p: fit.p,
            ci: fit.ci,
            inferenceReason: fit.inferenceReason,
            termReason: fit.termReason,
            r2: fit.r2,
            adjR2: fit.adjR2,
            df: fit.df,
            seBasis: fit.seBasis,
            nPatients: fit.nClusters,
            dfTerm: fit.dfTerm,
            centered: { age: mAge, ahi: mAhi }
          }
        : null,
      corr_age_ahi: rAA,
      perDecadeAge: perDecade,
      per10AHI: per10,
      cpapMs: cpapMs,
      cpapNights: nCpap,
      cpapOmittedReason: cpapOmitted,
      interaction_ms_per_decade_per10AHI: interScale,
      interaction_p: interP,
      ref: ref,
      refTreatedExcludedN: lowAhi.length - healthy.length,
      aucRaw: rRaw.auc,
      aucRawAged: rRawAged.auc,
      aucAdj: rAdj.auc,
      misattrFrac: misattr,
      flaggedN: flagged.length,
      falseOldN: falseOld.length
    };

    /* Publish the result object the other five analysis tools already publish. It was BUILT here
       all along and simply never reached a global, so nothing outside the page could read it — which
       is why `tools/analysis-rerun.mjs` listed this tool as uncapturable and why the cohort-gen 2.0
       re-cut could not include this paper. Same idiom and same try/catch as
       `nights-icc-analysis.js`'s `window.NIGHTS_ICC`. */
    try {
      window.HRV_CONFOUND = RESULT;
    } catch {}

    drawVsAge(ref);
    drawVsAhi();
    drawRoc(rCmp, rAdj, !adjRefused && ageAbsentN ? AGED.length : null);
  }

  // ── figures ──
  /* The largest finite value of field `k` in `rows`; -Infinity when there is none. A loop, never
     `Math.max.apply`: the engine puts each argument on the stack, so a cohort of about 130,000 nights
     gave `RangeError`, and the page permits 100,000 patients with 1 to 12 nights each. */
  function maxOf(rows, k) {
    var m = -Infinity;
    for (var i = 0; i < rows.length; i++) {
      var v = rows[i][k];
      if (typeof v === 'number' && v > m) m = v;
    }
    return m;
  }
  var SEV_COLOR = { none: '#39D98A', mild: '#3DE0D0', mod: '#FFB84D', severe: '#FF6B7A' };
  function ageColor(a) {
    if (a == null || !isFinite(a)) return '#8a94a3'; // no age: grey, never the colour of age 20
    var t = Math.max(0, Math.min(1, (a - 20) / 65));
    return 'hsl(' + Math.round(200 - t * 200) + ',70%,60%)';
  }
  function clearC(ctx, w, h) {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0f141b';
    ctx.fillRect(0, 0, w, h);
  }
  function frame(ctx, P, w, h, xmin, xmax, ymin, ymax, xlab, ylab) {
    ctx.strokeStyle = 'rgba(255,255,255,.14)';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#6f8096';
    ctx.font = '11px ui-monospace,monospace';
    ctx.beginPath();
    ctx.moveTo(P, 10);
    ctx.lineTo(P, h - P);
    ctx.lineTo(w - 12, h - P);
    ctx.stroke();
    // tick labels: 1 decimal when the axis span is small (e.g. a 0–1 ROC axis), else integer
    var fmtX = function (v) {
      return xmax - xmin <= 5 ? v.toFixed(1) : String(Math.round(v));
    };
    var fmtY = function (v) {
      return ymax - ymin <= 5 ? v.toFixed(1) : String(Math.round(v));
    };
    for (var i = 0; i <= 5; i++) {
      var xv = xmin + ((xmax - xmin) * i) / 5,
        yv = ymin + ((ymax - ymin) * i) / 5;
      var px = P + ((w - P - 12) * i) / 5,
        py = h - P - ((h - P - 10) * i) / 5;
      ctx.fillText(fmtX(xv), px - 8, h - P + 16);
      ctx.fillText(fmtY(yv), 6, py + 4);
      ctx.strokeStyle = 'rgba(255,255,255,.05)';
      ctx.beginPath();
      ctx.moveTo(P, py);
      ctx.lineTo(w - 12, py);
      ctx.stroke();
    }
    ctx.fillStyle = '#aab8cc';
    ctx.fillText(xlab, w / 2 - 30, h - 6);
    ctx.save();
    ctx.translate(12, h / 2 + 30);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(ylab, 0, 0);
    ctx.restore();
  }
  // N-aware point style so dense scatters render as a density gradient, not a saturated
  // block (overplotting). Large N → 1px points + low alpha so the cloud stays readable.
  function ptStyle() {
    var n = PTS.length;
    if (n <= 3000) return { r: 2.2, a: 0.5 };
    if (n <= 15000) return { r: 1.3, a: 0.32 };
    if (n <= 40000) return { r: 0.8, a: 0.2 };
    return { r: 0.6, a: 0.12 };
  }
  function dot(ctx, x, y, st) {
    if (st.r <= 0.85) {
      ctx.fillRect(x, y, 1, 1);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, st.r, 0, 7);
      ctx.fill();
    }
  }
  function drawVsAge(ref) {
    var cv = $('vsAge'),
      ctx = cv.getContext('2d'),
      w = cv.width,
      h = cv.height,
      P = 44;
    clearC(ctx, w, h);
    var ymax = 80;
    frame(ctx, P, w, h, 20, 85, 0, ymax, 'age (years)', 'measured rMSSD (ms)');
    var X = function (a) {
        return P + ((w - P - 12) * (a - 20)) / 65;
      },
      Y = function (v) {
        return h - P - ((h - P - 10) * v) / ymax;
      };
    var st = ptStyle();
    ctx.globalAlpha = st.a;
    PTS.forEach(function (p) {
      if (p.age == null || !isFinite(p.age)) return; // no age: no place on the age axis
      if (!has(p.ahi)) return; // no AHI: no severity colour
      ctx.fillStyle = SEV_COLOR[p.sev];
      dot(ctx, X(p.age), Y(p.rmssd), st);
    });
    ctx.globalAlpha = 1;
    if (ref) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(X(20), Y(ref.slope * 20 + ref.intercept));
      ctx.lineTo(X(85), Y(ref.slope * 85 + ref.intercept));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    $('ageLegend').innerHTML =
      'Dashed = healthy age reference (AHI&lt;5, persons with no CPAP night). <span class="chip" style="background:#39D98A"></span>none <span class="chip" style="background:#3DE0D0"></span>mild <span class="chip" style="background:#FFB84D"></span>mod <span class="chip" style="background:#FF6B7A"></span>severe. Apneic dots sit below the healthy age line at every age.';
  }
  function drawVsAhi() {
    var cv = $('vsAhi'),
      ctx = cv.getContext('2d'),
      w = cv.width,
      h = cv.height,
      P = 44;
    clearC(ctx, w, h);
    var xmax = Math.max(30, Math.ceil(maxOf(PTS, 'ahi') / 10) * 10),
      ymax = 80;
    frame(ctx, P, w, h, 0, xmax, 0, ymax, 'true AHI (events/h)', 'measured rMSSD (ms)');
    var X = function (a) {
        return P + ((w - P - 12) * a) / xmax;
      },
      Y = function (v) {
        return h - P - ((h - P - 10) * v) / ymax;
      };
    var st = ptStyle();
    ctx.globalAlpha = st.a;
    PTS.forEach(function (p) {
      if (!has(p.ahi)) return; // no AHI: no place on the AHI axis
      ctx.fillStyle = ageColor(p.age);
      dot(ctx, X(p.ahi), Y(p.rmssd), st);
    });
    ctx.globalAlpha = 1;
    $('ahiLegend').innerHTML = 'Colour = age (blue young → red old). At any AHI the age spread is wide — a young severe-OSA patient can out-score an old healthy one.';
  }
  function drawRoc(rRaw, rAdj, nCmp) {
    var cv = $('roc'),
      ctx = cv.getContext('2d'),
      w = cv.width,
      h = cv.height,
      P = 44;
    clearC(ctx, w, h);
    frame(ctx, P, w, h, 0, 1, 0, 1, 'false-positive rate', 'true-positive rate');
    var X = function (v) {
        return P + (w - P - 12) * v;
      },
      Y = function (v) {
        return h - P - (h - P - 10) * v;
      };
    ctx.strokeStyle = 'rgba(255,255,255,.25)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(X(0), Y(0));
    ctx.lineTo(X(1), Y(1));
    ctx.stroke();
    ctx.setLineDash([]);
    function curve(r, color) {
      if (!r.pts.length) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      r.pts.forEach(function (pt, i) {
        if (i === 0) ctx.moveTo(X(pt.x), Y(pt.y));
        else ctx.lineTo(X(pt.x), Y(pt.y));
      });
      ctx.stroke();
    }
    curve(rRaw, '#FFB84D');
    curve(rAdj, '#3DE0D0');
    ctx.font = '12px ui-monospace';
    ctx.fillStyle = '#FFB84D';
    ctx.fillText('raw rMSSD  AUC ' + (rRaw.auc != null ? rRaw.auc.toFixed(3) : '—'), X(0.42), Y(0.18));
    ctx.fillStyle = '#3DE0D0';
    ctx.fillText('age-adjusted  AUC ' + (rAdj.auc != null ? rAdj.auc.toFixed(3) : '—'), X(0.42), Y(0.1));
    $('rocLegend').textContent =
      'Detecting moderate+ OSA (AHI≥15). Age-adjustment (residual vs expected-for-age) lifts the curve — the same sensor, de-confounded.' +
      (nCmp != null ? ' Both curves use the ' + nCmp + ' nights with an age.' : '');
  }

  // ── exports ──
  function dl(name, text, mime) {
    var b = new Blob([text], { type: mime || 'text/plain' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = name;
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
    }, 1500);
  }
  /* One row for each night. `patient` is the last column, so the five older columns keep their
     places; it lets a reader group the nights by patient. An absent age, AHI or severity is an
     empty cell (`join` writes a null as nothing). */
  function buildCsv() {
    var rows = [['age', 'ahi', 'rmssd_measured', 'severity', 'cpap', 'patient']];
    PTS.forEach(function (p) {
      rows.push([p.age, p.ahi, p.rmssd, p.sev, p.cpap ? 1 : 0, p.id]);
    });
    return rows
      .map(function (r) {
        return r.join(',');
      })
      .join('\n');
  }
  $('dlCsv').onclick = function () {
    dl('hrv-confound-results.csv', buildCsv(), 'text/csv');
  };
  $('dlStats').onclick = function () {
    dl(
      'hrv-confound-stats.json',
      JSON.stringify(
        Object.assign(
          {
            generated: new Date().toISOString(),
            framing:
              'SIMULATION. age→HRV and apnea→HRV couplings are generator inputs (literature-anchored, planted ADDITIVELY → interaction≈0), editable. Full-cohort model rMSSD~age×AHI+CPAP fitted with SE/t/p/95%CI; the interaction term tests effect modification on the FULL N (no age-stratified subgroups). The age reference uses persons with AHI<5 and no CPAP night. rMSSD measured by real PulseDex. Quantifies screening error + single age-adjustment recovery; NOT clinical validation.'
          },
          RESULT
        ),
        null,
        2
      ),
      'application/json'
    );
  };
  $('dlFig').onclick = function () {
    var gap = 16;
    var c0 = $('vsAge');
    var W = c0.width * 2 + gap * 3,
      H = c0.height * 2 + gap * 3;
    var out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    var ctx = out.getContext('2d');
    ctx.fillStyle = '#0c0f14';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage($('vsAge'), gap, gap);
    ctx.drawImage($('vsAhi'), gap * 2 + c0.width, gap);
    ctx.drawImage($('roc'), gap, gap * 2 + c0.height);
    out.toBlob(function (b) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = 'hrv-confound-figures.png';
      a.click();
    }, 'image/png');
  };

  var CANCEL = false;
  function updEta() {
    var e = $('eta');
    if (!e) return;
    var N = Math.max(50, Math.min(100000, +$('nIn').value || 250));
    var rate = parseFloat(localStorage.getItem('hrvconf_ptPerSec'));
    if (rate && isFinite(rate) && rate > 0) {
      var sec = N / rate,
        mm = Math.floor(sec / 60),
        ss = Math.round(sec % 60);
      e.textContent =
        '\u2248 ' + (mm ? mm + 'm' + (ss < 10 ? '0' : '') + ss + 's' : ss + 's') + ' on this machine (' + rate.toFixed(0) + ' pt/s \u00b7 ' + (navigator.hardwareConcurrency || '?') + ' cores)';
    } else {
      e.textContent = '\u2191 first run calibrates a per-machine time estimate (real detectors, ' + (navigator.hardwareConcurrency || '?') + ' cores)';
    }
  }
  $('run').onclick = function () {
    run();
  };
  if ($('nIn')) $('nIn').addEventListener('input', updEta);
  updEta();
  if ($('cancel'))
    $('cancel').onclick = function () {
      CANCEL = true;
      $('cancel').disabled = true;
      setStatus('cancelling…', 'run');
    };
})();
