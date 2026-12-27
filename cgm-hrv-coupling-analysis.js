/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   cgm-hrv-coupling-analysis.js — "CGM variability ↔ nocturnal autonomic coupling".

   The cohort generator CO-GENERATES glycemia and heart-rate variability from a
   shared nocturnal physiology, so two INDEPENDENT nodes — GlucoDex (CGM) and
   PulseDex (RR→HRV) — run as real detectors on their own file formats should
   recover a COHERENT cross-node relationship. We test that.

   Mechanism planted in the generator (synth-gen.js + cohort-gen.js):
     · apnea burden raises nocturnal glucose   — renderGlucoAll: mmol += (ahi/40)·0.5·sin
     · apnea burden suppresses rMSSD            — cohort-gen: rmssd = base − 0.22·ahi (+CPAP)
     → AHI is a SHARED DRIVER: heavier nights show higher nocturnal glucose AND lower rMSSD.
     · discrete nocturnal HYPO events couple a glucose excursion (GlucoDex flags it)
       with a within-night rMSSD-suppression + tachycardia signature (buildRR hypo window).

   For each patient (FAST cohort, GlucoDex + RR present, ≥minNights):
     · rMSSD per night            — REAL pulsedex-dsp on the night's RR
     · nocturnal glucose per night — slice the continuous CGM stream to the sleep
       window [t0Ms , t0Ms+durSec] (floating wall-clock, Clock Contract) → REAL
       glucodex-dsp.analyze → nocturnal mean, CV, nHypo, dawn surge.

   Coupling is decomposed into POOLED / WITHIN-patient / BETWEEN-patient correlation,
   then the shared-driver hypothesis is tested by PARTIAL correlation controlling for
   the planted apnea burden (AHI). Discrete hypo-night coupling is scored as a paired
   within-patient contrast (hypo vs flat nights) + GlucoDex hypo-flag recall.

   HONEST FRAMING (in-page + export): synthetic ground truth. This certifies that the
   harness produces CROSS-NODE TEMPORAL COHERENCE and that two real detectors recover
   it — NOT a real-world CGM↔HRV effect size. The planted AHI is the shared latent
   (OxyDex's recovery of it is characterized in the ODI-4↔AHI paper). 100% local;
   reuses cohort-gen.js + two real-DSP harness realms (cohort-harness.html?node=…).
   ════════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  /* ∅ A job that THREW posts `{ type:'done', error }` with no `result` (cohort-worker.js), and this
     page advanced `pdone` and the progress bar over it, so the run finished as `done · N patients`
     over a population quietly smaller than `total` with nothing beside it. Failed jobs are reduced
     COVERAGE, so they are ANNOTATED, not refused (CLAUDE.md §∅, owner ruling 2026-09-17). Same
     remedy as `qrs-yield-analysis.js`'s `JOB_ERRORS`. The array rides the checkpoint, so a resumed
     run reports the failures of the WHOLE population its rows came from, not just this session's.
     `NOCT_ERRORS` counts the per-night refusals the worker names inside a successful job. */
  var JOB_ERRORS = [],
    NOCT_ERRORS = 0;
  /* ∅ Row CW-1 F5: a night with no CGM slice left BOTH arms with no record, so this page joined
     over what survived and named no population. The worker names each such night now, and the map
     counts it under its own reason. A skipped night is reduced COVERAGE, so it is annotated. */
  var NOCT_SKIPPED = {};
  /* ∅ CGM rows whose stamp the worker could not read, by reason. Such a row belongs to no day and
     no night, so no other counter here can hold it: an export in another date format read the same
     as a patient with no CGM. */
  var CGM_UNREAD = {};
  var pend = new Map(),
    seq = 1;
  var ROWS = []; // one per patient-night
  var SUBJ = []; // grouped per patient
  var RESULT = null;
  var RUN_ACTIVE = false; // true from runBegin to runEnd
  var minNights, targetSubj;

  /* ∅ Row CW-1 F5: `SUBJ.length + ' patients · ' + ROWS.length + ' nights'` read as one
     population and is two. `SUBJ` holds the patients with 2 or more nights, which is what every
     within-patient estimate reads; `ROWS` holds every scored night, including the nights of a
     one-night patient that no within-patient estimate sees. Name both counts. */
  function ptOwningRows() {
    var seen = {};
    ROWS.forEach(function (r) {
      if (r && r.seed != null) seen[r.seed] = 1;
    });
    return Object.keys(seen).length;
  }
  function popLine() {
    var owners = ptOwningRows();
    return SUBJ.length + ' patient(s) with 2+ nights · ' + ROWS.length + ' night(s) from ' + owners + ' patient(s)';
  }

  /* The annotation every status line carries: a run that lost jobs says so beside its N, and names
     the first reason a reader can act on. Silent when nothing failed. */
  function jobNote() {
    var p = [];
    if (JOB_ERRORS.length) p.push(JOB_ERRORS.length + ' job(s) FAILED and contributed no patient — first: ' + JOB_ERRORS[0]);
    if (NOCT_ERRORS) p.push(NOCT_ERRORS + ' night(s) refused by the CGM arm');
    /* The reasons are read off `NOCT_SKIPPED` itself, with no helper call: the suite extracts this
       body and applies each free variable, so a helper here would arrive as a non-function. */
    var skKeys = Object.keys(NOCT_SKIPPED).sort();
    var sk = skKeys.reduce(function (s, k) {
      return s + NOCT_SKIPPED[k];
    }, 0);
    if (sk)
      p.push(
        sk +
          ' night(s) carried no CGM slice (' +
          skKeys
            .map(function (k) {
              return k + ' ' + NOCT_SKIPPED[k];
            })
            .join(', ') +
          ')'
      );
    var ur = Object.keys(CGM_UNREAD).sort();
    if (ur.length)
      p.push(
        'CGM row(s) with an unreadable stamp: ' +
          ur
            .map(function (k) {
              return k + ' ' + CGM_UNREAD[k];
            })
            .join(', ')
      );
    return p.length ? ' · ' + p.join(' · ') : '';
  }

  var GCOL = { normal: '#58A6FF', preDM: '#FFB84D', T2D: '#FF6B7A' };

  function $(id) {
    return document.getElementById(id);
  }
  function setStatus(t, c) {
    var e = $('status');
    e.textContent = t;
    e.className = 'pill ' + (c || 'idle');
  }
  function setProg(f) {
    $('progBar').style.width = (Math.max(0, Math.min(1, f)) * 100).toFixed(1) + '%';
  }

  // ── Web Worker POOL (kind 'cgmcouple'): each worker GENERATES + SCORES a patient off the
  //   main thread — rMSSD/night (PulseDex) + nocturnal-slice glucose/night (GlucoDex) — giving
  //   true multicore. Results are order-invariant here (pooled / within / between correlations
  //   over the full set), so parallel collection equals the serial run.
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
        w.postMessage({ type: 'init', kind: 'cgmcouple' });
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

  // ── durable checkpoint + single-instance lock (preview refresh resumes, not restarts) ──
  function idbOpen() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open('cgmcpl_ckpt', 1);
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
  var RUN_ID = Math.random().toString(36).slice(2);
  function lockFresh() {
    try {
      var l = JSON.parse(localStorage.getItem('cgmcpl_lock') || 'null');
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
      localStorage.setItem('cgmcpl_lock', JSON.stringify({ id: RUN_ID, ts: Date.now() }));
    } catch {}
  }
  function lockRelease() {
    try {
      var l = lockFresh();
      if (l && l.id === RUN_ID) localStorage.removeItem('cgmcpl_lock');
    } catch {}
  }
  function fmtETA(sec) {
    if (!isFinite(sec) || sec < 0) return '—';
    var m = Math.floor(sec / 60),
      s = Math.round(sec % 60);
    return m ? m + 'm' + (s < 10 ? '0' : '') + s + 's' : s + 's';
  }

  // ── slice the continuous CGM stream to one night's sleep window ──
  //  Clock Contract: regex the zoned-ISO stamp into FLOATING wall-clock ms (the same
  //  frame as the night's t0Ms); never new Date(str). Glucose is 5-min cadence,
  //  seconds always 0, so the minute-resolution regex is exact.

  // ── stats helpers ──
  function mean(a) {
    return a.length
      ? a.reduce(function (x, y) {
          return x + y;
        }, 0) / a.length
      : 0;
  }
  function has(v) {
    return typeof v === 'number' && isFinite(v);
  }
  // pearson (with Fisher-z CI) + partial correlation single-sourced in analysis-stats.js
  // (TEST-COVERAGE-ANALYSIS 2026-07-15) — known-answer tested in dex-tests.js. Aliased so call
  // sites are untouched; behavior is identical.
  var pearson = AnalysisStats.pearsonCI;
  // partial r(x,y | z)
  var partial = AnalysisStats.partialCorr;
  function median(a) {
    if (!a.length) return null;
    var s = a.slice().sort(function (x, y) {
      return x - y;
    });
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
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
     it, so the downloads gave two different runs. */
  function runFailed(e) {
    setStatus('run stopped by an error: ' + (e && e.message ? e.message : String(e)), 'idle');
    clearResult();
    ['dlCsv', 'dlStats', 'dlFig'].forEach(function (id) {
      $(id).disabled = true;
    });
  }
  /* The start and the end of a run. `run` calls `runEnd` in a `finally`, so each way out of a run
     (the worker boot stop, an error in a lane, an error in a figure, the normal end) stops the
     heartbeat, gives the lock back and frees the run button. Before, an error left all three. */
  function runBegin() {
    lockBeat();
    RUN_ACTIVE = true;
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
    RUN_ACTIVE = false;
    lockRelease();
    $('run').disabled = false;
    if ($('cancel')) $('cancel').style.display = 'none';
  }
  /* The seed list of a run is a function of the three inputs and of the generator. A checkpoint is
     resumed only for the SAME list: it holds the hypo box and the seeds, and both are compared here.
     Before, the test read the count alone, and the two lists of one count are different patients,
     so a reload with the box set measured part of one list and part of the other. A checkpoint from
     before these two fields has neither, so it is not resumed and the run starts again.
     The refusal counts are a precondition too, never a default (CLAUDE.md §∅): a zero default would
     resume a checkpoint that never counted and publish 0 refusals for it. */
  function sameSeeds(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function resumable(resumeCk, want) {
    return !!(
      resumeCk &&
      resumeCk.ver === want.ver &&
      resumeCk.targetSubj === want.targetSubj &&
      resumeCk.minNights === want.minNights &&
      resumeCk.hypoEnrich === want.hypoEnrich &&
      sameSeeds(resumeCk.seeds, want.seeds) &&
      AnalysisStats.workLeft(resumeCk.work) > 0 &&
      resumeCk.work.total === want.seeds.length &&
      Array.isArray(resumeCk.ROWS) &&
      Array.isArray(resumeCk.SUBJ) &&
      typeof resumeCk.noctErrors === 'number' &&
      resumeCk.noctSkipped != null &&
      typeof resumeCk.noctSkipped === 'object' &&
      resumeCk.cgmUnread != null &&
      typeof resumeCk.cgmUnread === 'object'
    );
  }
  /* How the last run ended: `{ cancelled, total, finished }`. `total` is the count of patients in
     the seed list, and `finished` the count with an answer. null until a run ends. The same three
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
    minNights = Math.max(3, Math.min(12, +$('minN').value || 5));
    targetSubj = Math.max(10, Math.min(100000, +$('nSubj').value || 40));
    var hypoEnrich = !!($('hypoEnrich') && $('hypoEnrich').checked); // bias profile sampling toward hypo-carriers (generator untouched)
    var ver = genVer();
    var K = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
    setStatus('booting ' + K + '× PulseDex+GlucoDex worker realms…', 'run');
    setProg(0);
    if (!pool.length) await bootPool(K);
    var rdy = pool.filter(function (r) {
      return r.ready;
    });
    if (!rdy.length) {
      setStatus('worker boot failed — ' + bootCause(pool), 'idle');
      return;
    }

    // scan for patients carrying BOTH CGM and a cardiac source with ≥minNights (profiles only — cheap, deterministic)
    setStatus('scanning profiles…', 'run');
    var seeds = [],
      seed = 0,
      CAP = 2000000;
    while (seeds.length < targetSubj && seed < CAP) {
      var pf;
      try {
        pf = CohortGen.sampleProfile(seed);
      } catch {
        seed++;
        continue;
      }
      if (pf && pf.nNights >= minNights && pf.nodes.GlucoDex && (pf.nodes.PulseDex || pf.nodes.ECGDex) && (!hypoEnrich || pf.nocturnalHypo)) seeds.push(seed);
      seed++;
    }
    var total = seeds.length;

    var savedWork = null;
    if (resumable(resumeCk, { ver: ver, targetSubj: targetSubj, minNights: minNights, hypoEnrich: hypoEnrich, seeds: seeds })) {
      ROWS = resumeCk.ROWS;
      SUBJ = resumeCk.SUBJ;
      JOB_ERRORS = Array.isArray(resumeCk.jobErrors) ? resumeCk.jobErrors : [];
      NOCT_ERRORS = resumeCk.noctErrors;
      NOCT_SKIPPED = resumeCk.noctSkipped;
      CGM_UNREAD = resumeCk.cgmUnread;
      savedWork = resumeCk.work;
      setStatus('resuming ' + (total - AnalysisStats.workLeft(savedWork)) + '/' + total + '…', 'run');
    } else {
      ROWS = [];
      SUBJ = [];
      JOB_ERRORS = [];
      NOCT_ERRORS = 0;
      NOCT_SKIPPED = {};
      CGM_UNREAD = {};
      await ckptClear();
    }

    var work = AnalysisStats.workQueue(total, savedWork),
      pdone = 0,
      t0 = performance.now();
    setStatus('measuring ' + total + ' patients via ' + rdy.length + '× real DSP…', 'run');

    // PARALLEL: K lanes pull seeds; each worker returns pulse[] (rMSSD/night) + nocturnal[]
    // (sleep-window glucose/night) + meta (profile + ground truth). Join per night n.
    async function lane(rec) {
      while (!CANCEL) {
        var idx = work.take();
        if (idx == null) return;
        var sd = seeds[idx];
        var m = await runSeed(rec, sd);
        work.done(idx);
        pdone++;
        if (m && m.error) JOB_ERRORS.push(String(m.error));
        if (m && m.result && m.result.meta && m.result.meta.profile) {
          var res = m.result,
            prof = res.meta.profile;
          var gtN = {};
          ((res.meta.groundTruth && res.meta.groundTruth.nights) || []).forEach(function (gn) {
            gtN[gn.n] = gn;
          });
          var nocB = {};
          (res.nocturnal || []).forEach(function (x) {
            if (x && x.error) {
              NOCT_ERRORS++; // the worker named this night's refusal; count it, do not drop it
              return;
            }
            if (x && x.skipped) {
              // the worker named which half was absent; count it under that reason
              NOCT_SKIPPED[x.skipped] = (NOCT_SKIPPED[x.skipped] || 0) + 1; // absence-ok: a tally of skipped nights starts at a legal zero
              return;
            }
            if (!x) {
              // an entry that is not there has no night number: count it under its own reason
              NOCT_SKIPPED['entry-absent'] = (NOCT_SKIPPED['entry-absent'] || 0) + 1; // absence-ok: a tally of skipped nights starts at a legal zero
              return;
            }
            nocB[x.n] = x.score;
          });
          var unread = res.cgmUnread || {};
          Object.keys(unread).forEach(function (k) {
            CGM_UNREAD[k] = (CGM_UNREAD[k] || 0) + unread[k]; // absence-ok: a tally of unread rows starts at a legal zero
          });
          var subjNights = [];
          (res.pulse || []).forEach(function (pp) {
            var ps = pp.score || pp;
            if (!ps || ps.rmssd == null || !isFinite(ps.rmssd)) return;
            var g = nocB[ps.n];
            if (!g || g.mean == null || !isFinite(g.mean)) return;
            var gn = gtN[ps.n] || {};
            var rec2 = {
              seed: sd,
              age: prof.age,
              glyc: prof.glycemic,
              arc: prof.arc,
              night: ps.n,
              ahi: gn.ahiTruth,
              gluc: gn.gluc,
              cpap: !!gn.cpap,
              rmssd: ps.rmssd,
              gMean: g.mean,
              gCV: g.cv,
              nHypo: g.nHypo == null ? null : g.nHypo,
              nHypoWin: g.winHypo == null ? null : g.winHypo,
              dawn: g.dawnSurge
            };
            ROWS.push(rec2);
            subjNights.push(rec2);
          });
          if (subjNights.length >= 2) SUBJ.push({ seed: sd, glyc: prof.glycemic, age: prof.age, nights: subjNights });
        }
        var done = work.nDone();
        if (pdone % 8 === 0 || done === total) {
          var el = (performance.now() - t0) / 1000,
            rate = pdone / el;
          setProg(done / total);
          setStatus('patient ' + done + '/' + total + ' · ' + rdy.length + '× · ' + popLine() + jobNote() + ' · ETA ' + fmtETA((total - done) / (rate || 1)), 'run');
          await new Promise(function (r) {
            setTimeout(r, 0);
          });
        }
        if (pdone % 64 === 0)
          ckptSave({
            ver: ver,
            targetSubj: targetSubj,
            minNights: minNights,
            hypoEnrich: hypoEnrich,
            seeds: seeds,
            work: work.state(),
            ROWS: ROWS,
            SUBJ: SUBJ,
            jobErrors: JOB_ERRORS,
            noctErrors: NOCT_ERRORS,
            noctSkipped: NOCT_SKIPPED,
            cgmUnread: CGM_UNREAD,
            savedAt: Date.now()
          });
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
    else
      ckptSave({
        ver: ver,
        targetSubj: targetSubj,
        minNights: minNights,
        hypoEnrich: hypoEnrich,
        seeds: seeds,
        work: work.state(),
        ROWS: ROWS,
        SUBJ: SUBJ,
        jobErrors: JOB_ERRORS,
        noctErrors: NOCT_ERRORS,
        noctSkipped: NOCT_SKIPPED,
        cgmUnread: CGM_UNREAD,
        savedAt: Date.now()
      });
    try {
      localStorage.setItem('cgmcpl_ptPerSec', String(pdone / Math.max(0.001, elapsed)));
    } catch {}

    setProg(1);
    if ($('cancel')) $('cancel').style.display = 'none';
    setStatus((CANCEL ? 'cancelled — partial · ' : 'done · ') + popLine() + ' in ' + fmtETA(elapsed) + jobNote(), CANCEL || JOB_ERRORS.length ? 'idle' : 'done');
    try {
      updEta();
    } catch {}
    setRun({ cancelled: CANCEL, total: total, finished: work.nDone() });
    showRun();
  }
  /* The end of a run shows THIS run. A run with no row has no analysis, so it removes the result of
     the run before it: the cards, the table, the figures and the published object. Before, the page
     kept the last result under the status line of the new run. */
  function showRun() {
    if (ROWS.length) analyze();
    else clearResult();
    ['dlCsv', 'dlStats', 'dlFig'].forEach(function (id) {
      $(id).disabled = !ROWS.length;
    });
  }
  function clearResult() {
    RESULT = null;
    try {
      window.CGM_HRV_COUPLING = null;
    } catch {}
    ['headline', 'tblBody', 'scatterLeg', 'hypoLeg'].forEach(function (id) {
      $(id).innerHTML = '';
    });
    ['scatter', 'driver', 'hypo'].forEach(function (id) {
      var cv = $(id);
      clearC(cv.getContext('2d'), cv.width, cv.height);
    });
  }

  // ── analysis ──
  function analyze() {
    var yvar = $('gvar').value; // 'gMean' | 'gCV'
    var glabel = yvar === 'gCV' ? 'nocturnal CGM-CV (%)' : 'nocturnal mean glucose (mg/dL)';

    // pooled (night-level) correlations
    var rmAll = ROWS.map(function (r) {
      return r.rmssd;
    });
    var gAll = ROWS.map(function (r) {
      return r[yvar];
    });
    /* The rows are nights and the unit is the patient. The pooled legs take a patient bootstrap
       with a fixed seed, so their interval counts patients (STAT-L2 a, board #19411). */
    var idAll = ROWS.map(function (r) {
      return r.seed;
    });
    var pooled = AnalysisStats.pearsonClusterCI(gAll, rmAll, idAll, { seed: 1 });
    /* ∅ A night with no ground-truth AHI has no place in a leg that reads the AHI. One such night
       made the two pooled AHI legs refuse for ALL patients (`value-absent`), and the page gave no
       reason. The AHI legs take the nights WITH an AHI, and `ahiAbsent` counts the others. The
       glucose legs do not read the AHI, so they keep all nights. */
    var ahiRows = ROWS.filter(function (r) {
      return has(r.ahi);
    });
    var ahiAbsent = ROWS.length - ahiRows.length;
    var aKnown = ahiRows.map(function (r) {
        return r.ahi;
      }),
      idKnown = ahiRows.map(function (r) {
        return r.seed;
      });
    var rgA = AnalysisStats.pearsonClusterCI(
        aKnown,
        ahiRows.map(function (r) {
          return r[yvar];
        }),
        idKnown,
        { seed: 1 }
      ),
      rmA = AnalysisStats.pearsonClusterCI(
        aKnown,
        ahiRows.map(function (r) {
          return r.rmssd;
        }),
        idKnown,
        { seed: 1 }
      );

    // within-patient residuals (center each var by patient mean) & between-patient (patient means)
    var winG = [],
      winM = [],
      parG = [],
      parM = [],
      parA = [],
      btwG = [],
      btwM = [],
      winPatients = 0,
      winAbsent = 0,
      winSingle = 0;
    /* ∅ A night whose glucose value is absent has no residual. The CGM-CV is null when the slice has
       no SD, and `null - mean` is the mean with its sign turned: such a night stood in the within arm
       as a CV of 0. It now leaves the arm, and `winAbsent` counts it. The pooled leg refuses by name
       on the same nights (`value-absent`). */
    SUBJ.forEach(function (su) {
      var ns = su.nights.filter(function (r) {
        return has(r[yvar]);
      });
      winAbsent += su.nights.length - ns.length;
      /* A patient with one night left has no within-patient contrast. That night leaves the arm
         too, under its own count: the arm, `winAbsent` and `winSingle` give all nights of `SUBJ`. */
      if (ns.length < 2) {
        winSingle += ns.length;
        return;
      }
      winPatients++;
      var mg = mean(
        ns.map(function (r) {
          return r[yvar];
        })
      );
      var mm = mean(
        ns.map(function (r) {
          return r.rmssd;
        })
      );
      btwG.push(mg);
      btwM.push(mm);
      ns.forEach(function (r) {
        winG.push(r[yvar] - mg);
        winM.push(r.rmssd - mm);
      });
      /* The partial r needs the three residuals of ONE set of nights: the nights of this patient
         with a glucose value AND an AHI, centred on their own means. With an AHI on each night
         they are the nights of the arm above. Fewer than 2 give the patient no AHI contrast. */
      var na = ns.filter(function (r) {
        return has(r.ahi);
      });
      if (na.length < 2) return;
      var pg = mean(
          na.map(function (r) {
            return r[yvar];
          })
        ),
        pm = mean(
          na.map(function (r) {
            return r.rmssd;
          })
        ),
        pa = mean(
          na.map(function (r) {
            return r.ahi;
          })
        );
      na.forEach(function (r) {
        parG.push(r[yvar] - pg);
        parM.push(r.rmssd - pm);
        parA.push(r.ahi - pa);
      });
    });
    /* Centring on each patient's mean spends one degree of freedom for each patient, so the within
       interval takes nights − patients − 2 (STAT-L2 b). The between leg has one row for each patient. */
    var within = pearson(winG, winM, { groups: winPatients }),
      between = pearson(btwG, btwM);
    // partial within-patient r(gluc, rmssd | AHI), all on within residuals
    var rwGM = pearson(parG, parM),
      rwGA = pearson(parG, parA),
      rwMA = pearson(parM, parA);
    var partWin = within && rwGM && rwGA && rwMA ? partial(rwGM.r, rwGA.r, rwMA.r) : null;

    // discrete hypo coupling — paired within-patient (hypo vs flat nights)
    // recall: window-LOCAL hypo (nHypoWin, the fixed slice-safe detector); hypoFlagHit
    // keeps the legacy full-context analyze() flag (nHypo) for before/after comparison.
    // Each leg carries its OWN denominator. A night whose detector read nothing
    // reports `null`, and a null is EXCLUDED from that leg, never counted as a miss:
    // checked + excluded = eligible on both legs.
    var dRm = [],
      dCv = [],
      hypoRecallHit = 0,
      hypoFlagHit = 0,
      hypoRecallN = 0,
      hypoFlagN = 0,
      hypoEligible = 0,
      cvAbsent = 0;
    SUBJ.forEach(function (su) {
      var hyp = su.nights.filter(function (r) {
        return r.gluc === 'hypo';
      });
      var flat = su.nights.filter(function (r) {
        return r.gluc === 'flat';
      });
      hyp.forEach(function (r) {
        hypoEligible++;
        if (r.nHypoWin != null) {
          hypoRecallN++;
          if (r.nHypoWin > 0) hypoRecallHit++;
        }
        if (r.nHypo != null) {
          hypoFlagN++;
          if (r.nHypo > 0) hypoFlagHit++;
        }
      });
      if (hyp.length && flat.length) {
        dRm.push(
          mean(
            hyp.map(function (r) {
              return r.rmssd;
            })
          ) -
            mean(
              flat.map(function (r) {
                return r.rmssd;
              })
            )
        );
        /* ∅ The CV contrast takes the nights that have a CV, and it needs one on each side. A null
           CV was a 0 in the mean of its arm; now it leaves the arm and `cvAbsent` counts it. The
           rMSSD contrast above does not read the CV, so it keeps all the nights of the pair. */
        var hypCv = hyp
          .map(function (r) {
            return r.gCV;
          })
          .filter(has);
        var flatCv = flat
          .map(function (r) {
            return r.gCV;
          })
          .filter(has);
        cvAbsent += hyp.length + flat.length - hypCv.length - flatCv.length;
        if (hypCv.length && flatCv.length) dCv.push(mean(hypCv) - mean(flatCv));
      }
    });
    var hypoRecall = hypoRecallN ? hypoRecallHit / hypoRecallN : null;
    var hypoFlagRecall = hypoFlagN ? hypoFlagHit / hypoFlagN : null;

    // ── headline ──
    var winNote = winAbsent ? ' · ' + winAbsent + ' night(s) with no value left out' : '';
    var ahiNote = ahiAbsent ? ' · ' + ahiAbsent + ' night(s) with no AHI left out' : '';
    var cards = '';
    cards += hcard(
      '#3DE0D0',
      /* ∅ The label says within-patient, so only the within-patient r may stand under it. This
         used to fall back to the POOLED r, which answers a different question and reads as the
         card's own headline. An absent within-patient fit refuses; the sub-line below still names
         the pooled r, under its own name. */
      within ? fmtR(within.r) : '—',
      'within-patient rMSSD ↔ ' + (yvar === 'gCV' ? 'CGM-CV' : 'nocturnal glucose'),
      within ? 'night-level, ' + within.n + ' nights of ' + winPatients + ' patients' + winNote + ' · pooled ' + (pooled ? fmtR(pooled.r) : '—') : '—'
    );
    cards += hcard('#58A6FF', partWin != null ? fmtR(partWin) : '—', 'same coupling, partialling out apnea burden', 'shared-driver test — collapse ⇒ AHI-mediated');
    cards += hcard(
      '#FFB84D',
      rgA && rmA ? fmtR(rgA.r) + ' / ' + fmtR(rmA.r) : '—',
      'apnea burden drives both: glucose ↑ / rMSSD ↓',
      'the shared latent (AHI), ' + (rgA ? rgA.n + ' nights of ' + (rgA.nClusters != null ? rgA.nClusters : '—') + ' patients' : '— nights') + ahiNote
    );
    $('headline').innerHTML = cards;

    // ── table ──
    var tb = '';
    tb += crow('rMSSD ↔ ' + (yvar === 'gCV' ? 'CGM-CV' : 'nocturnal glucose'), 'pooled (all nights)', pooled);
    tb += crow('rMSSD ↔ ' + (yvar === 'gCV' ? 'CGM-CV' : 'nocturnal glucose'), 'within-patient', within, true);
    tb += crow('rMSSD ↔ ' + (yvar === 'gCV' ? 'CGM-CV' : 'nocturnal glucose'), 'between-patient', between);
    tb += crow('rMSSD ↔ ' + (yvar === 'gCV' ? 'CGM-CV' : 'nocturnal glucose'), 'within · partial | AHI', partWin != null ? { r: partWin, n: parG.length } : null);
    tb += crow((yvar === 'gCV' ? 'CGM-CV' : 'nocturnal glucose') + ' ↔ apnea burden (AHI)', 'pooled', rgA);
    tb += crow('rMSSD ↔ apnea burden (AHI)', 'pooled', rmA);
    $('tblBody').innerHTML = tb;

    RESULT = {
      generated: new Date().toISOString(),
      glucoseVar: yvar,
      minNights: minNights,
      nPatients: SUBJ.length,
      jobErrors: JOB_ERRORS.length,
      jobErrorFirst: JOB_ERRORS.length ? String(JOB_ERRORS[0]) : null,
      noctErrors: NOCT_ERRORS,
      noctSkipped: NOCT_SKIPPED,
      cgmUnread: CGM_UNREAD,
      nNights: ROWS.length,
      cancelled: RUN ? RUN.cancelled : null,
      total: RUN ? RUN.total : null,
      finished: RUN ? RUN.finished : null,
      framing:
        'Cross-node coupling on co-generated synthetic patients (FAST cohort). rMSSD (REAL pulsedex-dsp) and nocturnal glucose (REAL glucodex-dsp on the [t0,t0+dur] sleep-window slice) measured per night by two INDEPENDENT detectors on their own file formats. Coupling decomposed POOLED / WITHIN-patient / BETWEEN-patient; partial correlation controls for the planted apnea burden (AHI, the shared latent driver). Discrete nocturnal-hypo coupling scored as a paired within-patient hypo-vs-flat contrast + GlucoDex hypo-flag recall. Synthetic ground truth — certifies harness cross-node coherence + two-detector recovery, not a real-world CGM↔HRV effect size.',
      coupling: {
        pooled: r2obj(pooled),
        within: r2obj(within),
        withinNightsExcluded: winAbsent,
        withinExcludedReason: 'the night has no value of the chosen glucose variable',
        withinNightsSingle: winSingle,
        withinSingleReason: 'the patient has fewer than 2 nights with a value, so the night has no within-patient contrast',
        between: r2obj(between),
        within_partial_AHI: partWin != null ? +partWin.toFixed(3) : null,
        within_partial_AHI_nights: parG.length,
        ahiNightsExcluded: ahiAbsent,
        ahiExcludedReason: 'the night has no ground-truth AHI',
        glucose_vs_AHI: r2obj(rgA),
        rmssd_vs_AHI: r2obj(rmA)
      },
      hypo: {
        recall: hypoRecall != null ? +hypoRecall.toFixed(3) : null,
        recallMethod: 'window-local ≥15-min run <70 mg/dL on the slice',
        flagRecall: hypoFlagRecall != null ? +hypoFlagRecall.toFixed(3) : null,
        flagRecallMethod: 'legacy glucodex analyze() nocturnalHypo flag (full-context, slice-truncated)',
        enriched: !!($('hypoEnrich') && $('hypoEnrich').checked),
        nHypoNights: hypoRecallN,
        nHypoNightsFlag: hypoFlagN,
        nHypoNightsEligible: hypoEligible,
        nHypoNightsExcluded: hypoEligible - hypoRecallN,
        nHypoNightsExcludedFlag: hypoEligible - hypoFlagN,
        excludedReason: 'window-local detector read no finite CGM value on the slice',
        pairedPatients: dRm.length,
        medianDeltaRmssd: median(dRm),
        pairedPatientsCV: dCv.length,
        cvNightsExcluded: cvAbsent,
        medianDeltaCV: median(dCv)
      }
    };
    try {
      window.CGM_HRV_COUPLING = RESULT;
    } catch {}

    drawScatter(yvar, glabel, within);
    drawDriver(within, partWin, rgA, rmA, yvar);
    drawDrivers(yvar);
  }

  function fmtR(r) {
    return r == null ? '—' : (r >= 0 ? '+' : '−') + Math.abs(r).toFixed(2);
  }
  function r2obj(p) {
    if (!p) return null;
    /* ∅ An interval that was refused is null with its reason, never a pair of zeros. `nPatients`
       is the count the interval rests on; `n` stays the count of rows. */
    var pat = p.nClusters != null ? p.nClusters : p.nGroups != null ? p.nGroups : null;
    return {
      r: p.r == null ? null : +p.r.toFixed(3), // §∅ — an absent input value leaves no r (`value-absent`)
      n: p.n,
      nPatients: pat,
      ci: p.lo != null && p.hi != null ? [+p.lo.toFixed(3), +p.hi.toFixed(3)] : null,
      ciBasis: p.ciBasis || (p.nGroups != null ? 'fisher-z-within' : 'fisher-z'),
      ciReason: p.ciReason || null
    };
  }
  function hcard(col, big, k, sub) {
    return '<div class="hcard"><div class="hl" style="color:' + col + '">' + big + '</div><div class="hk">' + k + '</div><div class="hs">' + sub + '</div></div>';
  }
  function crow(pair, level, p, hi) {
    var r = p ? p.r : null,
      n = p ? p.n : null,
      pat = p ? (p.nClusters != null ? p.nClusters : p.nGroups != null ? p.nGroups : null) : null,
      ci = p && p.lo != null ? fmtR(p.lo) + ', ' + fmtR(p.hi) : '—';
    return (
      '<tr' +
      (hi ? ' style="background:rgba(61,224,208,.06)"' : '') +
      '>' +
      '<td>' +
      pair +
      '</td><td class="dim">' +
      level +
      '</td>' +
      '<td class="num" style="color:' +
      (r == null ? 'var(--text3)' : r < 0 ? 'var(--teal)' : 'var(--amber)') +
      '">' +
      fmtR(r) +
      '</td>' +
      '<td class="num">' +
      (n == null ? '—' : pat != null ? n + ' nights · ' + pat + ' patients' : n) +
      '</td>' +
      '<td class="num dim">' +
      ci +
      '</td></tr>'
    );
  }

  // ════════ figures ════════
  /* The largest (`sign` 1) or the smallest (`sign` -1) number in `a`; ∓Infinity when there is none.
     A loop, never `Math.max.apply`: the engine puts each argument on the stack, so about 130,000
     nights gave `RangeError`, and the page permits 100,000 patients with 3 to 12 nights each. */
  function spanOf(a, sign) {
    var m = -Infinity;
    for (var i = 0; i < a.length; i++) {
      var v = a[i];
      if (typeof v === 'number' && v * sign > m) m = v * sign;
    }
    return m * sign;
  }
  function clearC(ctx, w, h) {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0f141b';
    ctx.fillRect(0, 0, w, h);
  }
  function rrect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  // N-aware point style (ported from hrv-confound-analysis.js; SYNTH-TEXTURE-PAPERS-RERUN-FOLLOWUPS Part 2).
  function ptStyle(n) {
    if (n <= 3000) return { r: 2.6, a: 0.55 };
    if (n <= 15000) return { r: 1.5, a: 0.3 };
    if (n <= 40000) return { r: 0.9, a: 0.18 };
    return { r: 0.6, a: 0.11 };
  }
  function dot(ctx, x, y, st) {
    if (st.r <= 0.9) {
      ctx.fillRect(x, y, 1, 1);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, st.r, 0, 7);
      ctx.fill();
    }
  }

  // within-patient residual scatter: Δglucose vs ΔrMSSD (centered per patient)
  function drawScatter(yvar, glabel, within) {
    var cv = $('scatter'),
      ctx = cv.getContext('2d'),
      w = cv.width,
      h = cv.height,
      P = 52;
    clearC(ctx, w, h);
    var pts = [];
    SUBJ.forEach(function (su) {
      // the same nights as the within arm of `analyze`: a night with no value has no residual
      var ns = su.nights.filter(function (r) {
        return has(r[yvar]);
      });
      if (ns.length < 2) return;
      var mg = mean(
          ns.map(function (r) {
            return r[yvar];
          })
        ),
        mm = mean(
          ns.map(function (r) {
            return r.rmssd;
          })
        );
      ns.forEach(function (r) {
        pts.push({ x: r[yvar] - mg, y: r.rmssd - mm, c: GCOL[r.glyc] || '#9fb0c4' });
      });
    });
    if (!pts.length) {
      ctx.fillStyle = '#6f8096';
      ctx.font = '12px ui-monospace';
      ctx.fillText('run to populate', 20, 40);
      return;
    }
    var xs = pts.map(function (p) {
        return p.x;
      }),
      ys = pts.map(function (p) {
        return p.y;
      });
    var xmax = Math.max(1, -spanOf(xs, -1), spanOf(xs, 1)) * 1.08;
    var ymax = Math.max(1, -spanOf(ys, -1), spanOf(ys, 1)) * 1.08;
    var X = function (v) {
      return P + ((w - P - 16) * (v + xmax)) / (2 * xmax);
    };
    var Y = function (v) {
      return h - P - ((h - P - 14) * (v + ymax)) / (2 * ymax);
    };
    // axes through origin
    ctx.strokeStyle = 'rgba(255,255,255,.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(X(0), 14);
    ctx.lineTo(X(0), h - P);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(P, Y(0));
    ctx.lineTo(w - 16, Y(0));
    ctx.stroke();
    ctx.fillStyle = '#6f8096';
    ctx.font = '10px ui-monospace';
    ctx.fillText('+', X(xmax) - 16, Y(0) - 6);
    ctx.fillText('Δ ' + (yvar === 'gCV' ? 'CV' : 'glucose') + ' (night − patient mean) →', P, h - P + 22);
    ctx.save();
    ctx.translate(15, h / 2 + 64);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Δ rMSSD (night − patient mean, ms) →', 0, 0);
    ctx.restore();
    // points
    var stS = ptStyle(pts.length);
    ctx.globalAlpha = stS.a;
    pts.forEach(function (p) {
      ctx.fillStyle = p.c;
      dot(ctx, X(p.x), Y(p.y), stS);
    });
    ctx.globalAlpha = 1;
    // OLS line through residuals (origin)
    if (within) {
      var sl = within.slope;
      ctx.strokeStyle = '#3DE0D0';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(X(-xmax), Y(-xmax * sl));
      ctx.lineTo(X(xmax), Y(xmax * sl));
      ctx.stroke();
      ctx.fillStyle = '#e6edf6';
      ctx.font = 'bold 12px ui-monospace';
      ctx.fillText('within r = ' + fmtR(within.r), w - 168, 26);
    }
    $('scatterLeg').innerHTML =
      'Each point = one patient-night, centered on that patient\u2019s own mean (removes between-patient glycemic class). ' +
      '<span class="chip" style="background:' +
      GCOL.normal +
      '"></span>normal &nbsp;<span class="chip" style="background:' +
      GCOL.preDM +
      '"></span>pre-DM &nbsp;<span class="chip" style="background:' +
      GCOL.T2D +
      '"></span>T2D. ' +
      'The negative slope is the within-patient coupling: heavier nights run higher glucose and lower rMSSD.';
  }

  // shared-driver bars: |r| for within coupling raw vs partial|AHI, and the two driver legs
  function drawDriver(within, partWin, rgA, rmA, yvar) {
    var cv = $('driver'),
      ctx = cv.getContext('2d'),
      w = cv.width,
      h = cv.height;
    clearC(ctx, w, h);
    var glab = yvar === 'gCV' ? 'CV' : 'gluc';
    var bars = [
      { lab: 'rMSSD↔' + glab + ' (within)', r: within ? within.r : null, col: '#3DE0D0' },
      { lab: 'rMSSD↔' + glab + ' | AHI', r: partWin, col: '#58A6FF' },
      { lab: glab + ' ↔ AHI', r: rgA ? rgA.r : null, col: '#FFB84D' },
      { lab: 'rMSSD ↔ AHI', r: rmA ? rmA.r : null, col: '#B98AFF' }
    ];
    var P = 132,
      top = 22,
      rowH = 50,
      x0 = P,
      x1 = w - 54,
      span = x1 - x0;
    for (var t = 0; t <= 5; t++) {
      var gx = x0 + (span * t) / 5;
      ctx.strokeStyle = 'rgba(255,255,255,.06)';
      ctx.beginPath();
      ctx.moveTo(gx, top - 6);
      ctx.lineTo(gx, top + rowH * bars.length - 12);
      ctx.stroke();
      ctx.fillStyle = '#6f8096';
      ctx.font = '10px ui-monospace';
      ctx.fillText((t / 5).toFixed(1), gx - 7, top + rowH * bars.length + 2);
    }
    bars.forEach(function (b, i) {
      var y = top + i * rowH,
        bh = 22;
      ctx.fillStyle = '#cdd9e8';
      ctx.font = '11px ui-monospace';
      ctx.textAlign = 'right';
      ctx.fillText(b.lab, P - 8, y + 15);
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255,255,255,.07)';
      rrect(ctx, x0, y, span, bh, 5);
      ctx.fill();
      if (b.r != null) {
        var mag = Math.min(1, Math.abs(b.r));
        ctx.fillStyle = b.col;
        rrect(ctx, x0, y, span * mag, bh, 5);
        ctx.fill();
        ctx.fillStyle = '#0b0e13';
        ctx.font = 'bold 11px ui-monospace';
        ctx.fillText(fmtR(b.r), x0 + 7, y + 15);
      } else {
        ctx.fillStyle = '#6f8096';
        ctx.font = '11px ui-monospace';
        ctx.fillText('—', x0 + 7, y + 15);
      }
    });
    ctx.fillStyle = '#9fb0c4';
    ctx.font = '11px ui-monospace';
    ctx.fillText('| r |  ·  the coupling (top) collapses once apnea burden is partialled out', 10, top + rowH * bars.length + 2);
  }

  // the two driver legs as scatter — AHI vs nocturnal glucose, and AHI vs rMSSD —
  // the mechanism the partial-correlation collapse quantifies. Well-powered (all nights).
  /* ∅ The points of the left driver panel. A night with no value of the glucose variable has no
     place on the y axis: `Y(null)` is the place of 0, so such a night stood in the plot as a dot at
     0 and pulled the fitted line. It leaves the panel, and the caption gives the panel its count. */
  function driverLeft(yvar) {
    return ROWS.filter(function (r) {
      return has(r[yvar]) && has(r.ahi);
    }).map(function (r) {
      return { x: r.ahi, y: r[yvar], c: GCOL[r.glyc] || '#9fb0c4' };
    });
  }
  /* The right panel: rMSSD against the AHI. A night with no AHI has no place on the AHI axis. */
  function driverRight() {
    return ROWS.filter(function (r) {
      return has(r.ahi);
    }).map(function (r) {
      return { x: r.ahi, y: r.rmssd, c: GCOL[r.glyc] || '#9fb0c4' };
    });
  }
  function drawDrivers(yvar) {
    var cv = $('hypo'),
      ctx = cv.getContext('2d'),
      w = cv.width,
      h = cv.height;
    clearC(ctx, w, h);
    var gap = 40,
      pw = (w - gap) / 2;
    var glab = yvar === 'gCV' ? 'nocturnal CGM-CV (%)' : 'nocturnal mean glucose (mg/dL)';
    var left = driverLeft(yvar);
    panel(ctx, 0, pw, h, left, 'apnea burden (AHI, events/h) →', glab, '#FFB84D');
    panel(ctx, pw + gap, pw, h, driverRight(), 'apnea burden (AHI, events/h) →', 'rMSSD (ms)', '#B98AFF');
    $('hypoLeg').innerHTML =
      'The two legs of the shared driver, each a real-detector readout: the left over the ' +
      left.length +
      ' nights with a glucose value, the right over all ' +
      ROWS.length +
      ' nights. ' +
      'Apnea burden raises nocturnal glucose (left, GlucoDex) and suppresses rMSSD (right, PulseDex) — opposite signs, ' +
      'so the two metrics correlate negatively with no direct link. Color = glycemic class ' +
      '(<span class="chip" style="background:' +
      GCOL.normal +
      '"></span>normal ' +
      '<span class="chip" style="background:' +
      GCOL.preDM +
      '"></span>pre-DM ' +
      '<span class="chip" style="background:' +
      GCOL.T2D +
      '"></span>T2D), which shifts glucose level but not the AHI slope.';
  }
  function panel(ctx, ox, pw, h, pts, xlab, ylab, lineCol) {
    var P = 56,
      top = 16;
    if (!pts.length) {
      ctx.fillStyle = '#6f8096';
      ctx.font = '12px ui-monospace';
      ctx.fillText('run to populate', ox + 20, 40);
      return;
    }
    var xs = pts.map(function (p) {
        return p.x;
      }),
      ys = pts.map(function (p) {
        return p.y;
      });
    var xmax = spanOf(xs, 1) * 1.05,
      ymin = spanOf(ys, -1),
      ymax = spanOf(ys, 1);
    var ylo = ymin - (ymax - ymin) * 0.08,
      yhi = ymax + (ymax - ymin) * 0.08;
    var X = function (v) {
      return ox + P + ((pw - P - 16) * v) / (xmax || 1);
    };
    var Y = function (v) {
      return h - P - ((h - P - top - 4) * (v - ylo)) / (yhi - ylo || 1);
    };
    ctx.strokeStyle = 'rgba(255,255,255,.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ox + P, top);
    ctx.lineTo(ox + P, h - P);
    ctx.lineTo(ox + pw - 16, h - P);
    ctx.stroke();
    ctx.fillStyle = '#6f8096';
    ctx.font = '10px ui-monospace';
    for (var g = 0; g <= 4; g++) {
      var yv = ylo + ((yhi - ylo) * g) / 4;
      ctx.fillText(Math.round(yv), ox + 18, Y(yv) + 4);
      ctx.strokeStyle = 'rgba(255,255,255,.05)';
      ctx.beginPath();
      ctx.moveTo(ox + P, Y(yv));
      ctx.lineTo(ox + pw - 16, Y(yv));
      ctx.stroke();
    }
    ctx.fillStyle = '#9fb0c4';
    ctx.font = '11px ui-monospace';
    ctx.fillText(xlab, ox + P, h - P + 22);
    ctx.save();
    ctx.translate(ox + 14, h / 2 + ylab.length * 3);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(ylab, 0, 0);
    ctx.restore();
    var stP = ptStyle(pts.length);
    ctx.globalAlpha = stP.a;
    pts.forEach(function (p) {
      ctx.fillStyle = p.c;
      dot(ctx, X(p.x), Y(p.y), stP);
    });
    ctx.globalAlpha = 1;
    // OLS line
    var pr = pearson(xs, ys);
    if (pr) {
      var b = pr.slope,
        a = pr.my - b * pr.mx;
      ctx.strokeStyle = lineCol;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(X(0), Y(a));
      ctx.lineTo(X(xmax), Y(a + b * xmax));
      ctx.stroke();
      ctx.fillStyle = '#e6edf6';
      ctx.font = 'bold 12px ui-monospace';
      ctx.fillText('r = ' + fmtR(pr.r), ox + pw - 96, top + 12);
    }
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
  $('dlCsv').onclick = function () {
    var rows = [['seed', 'age', 'glycemic', 'arc', 'night', 'ahi', 'gluc_kind', 'cpap', 'rmssd', 'noct_gMean', 'noct_gCV', 'nHypo', 'nHypoWin', 'dawnSurge']];
    ROWS.forEach(function (r) {
      rows.push([
        r.seed,
        r.age,
        r.glyc,
        r.arc,
        r.night,
        r.ahi,
        r.gluc,
        r.cpap,
        r.rmssd,
        r.gMean,
        r.gCV,
        r.nHypo == null ? '' : r.nHypo,
        r.nHypoWin == null ? '' : r.nHypoWin,
        r.dawn == null ? '' : r.dawn
      ]);
    });
    dl(
      'cgm-hrv-coupling-results.csv',
      rows
        .map(function (r) {
          return r.join(',');
        })
        .join('\n'),
      'text/csv'
    );
  };
  $('dlStats').onclick = function () {
    dl('cgm-hrv-coupling-stats.json', JSON.stringify(RESULT, null, 2), 'application/json');
  };
  $('dlFig').onclick = function () {
    var a = $('scatter'),
      b = $('driver'),
      c = $('hypo'),
      gap = 16;
    var W = Math.max(a.width + b.width + gap, c.width) + gap * 2,
      H = Math.max(a.height, b.height) + c.height + gap * 3;
    var out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    var ctx = out.getContext('2d');
    ctx.fillStyle = '#0c0f14';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(a, gap, gap);
    ctx.drawImage(b, gap * 2 + a.width, gap);
    ctx.drawImage(c, gap, gap * 2 + Math.max(a.height, b.height));
    out.toBlob(function (bl) {
      var u = URL.createObjectURL(bl);
      var an = document.createElement('a');
      an.href = u;
      an.download = 'cgm-hrv-coupling-figures.png';
      an.click();
    }, 'image/png');
  };
  /* During a run a change of the glucose list does nothing. `RESULT` is then that of the run
     before, and `ROWS` holds the part of this run that is ready, so an analysis here showed a
     partial result with no mark. The end of the run reads the list and calls `analyze()`. */
  $('gvar').onchange = function () {
    if (RESULT && !RUN_ACTIVE) analyze();
  };
  var CANCEL = false;
  $('run').onclick = function () {
    run();
  };
  if ($('cancel'))
    $('cancel').onclick = function () {
      CANCEL = true;
      $('cancel').disabled = true;
      setStatus('cancelling…', 'run');
    };
  function updEta() {
    var e = $('eta');
    if (!e) return;
    var n = Math.max(10, Math.min(100000, +$('nSubj').value || 40));
    var rate = parseFloat(localStorage.getItem('cgmcpl_ptPerSec'));
    if (rate && isFinite(rate) && rate > 0) e.textContent = '≈ ' + fmtETA(n / rate) + ' on this machine (' + rate.toFixed(0) + ' pt/s · ' + (navigator.hardwareConcurrency || '?') + ' cores)';
    else e.textContent = '↑ first run calibrates a per-machine time estimate (real detectors, ' + (navigator.hardwareConcurrency || '?') + ' cores)';
  }
  if ($('nSubj')) $('nSubj').addEventListener('input', updEta);
  updEta();
  (function () {
    async function tryResume() {
      try {
        var ck = await ckptLoad();
        if (!(ck && ck.ver === genVer() && AnalysisStats.workLeft(ck.work) > 0 && ck.savedAt > 0 && Date.now() - ck.savedAt < 20 * 60000)) return;
        if (lockHeldByOther()) {
          setStatus('another instance running ' + (ck.work.total - AnalysisStats.workLeft(ck.work)) + '/' + ck.targetSubj + '… (watching)', 'run');
          setTimeout(tryResume, 5000 + Math.random() * 2000);
          return;
        }
        if ($('nSubj')) $('nSubj').value = ck.targetSubj;
        if ($('minN')) $('minN').value = ck.minNights;
        // the box changes the seed list, so the resume puts it back; a reload gives a clear box
        if ($('hypoEnrich') && typeof ck.hypoEnrich === 'boolean') $('hypoEnrich').checked = ck.hypoEnrich;
        setStatus('resuming previous run ' + (ck.work.total - AnalysisStats.workLeft(ck.work)) + '…', 'run');
        run(ck);
      } catch {}
    }
    tryResume();
  })();
})();
