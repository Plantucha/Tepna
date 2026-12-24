/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   nights-icc-analysis.js — "How many nights?" test-retest reliability engine.

   For each STABLE (flat-arc) synthetic patient in the 1–12-night longitudinal lane
   we measure three single-signal metrics PER OCCASION with the REAL Dex detectors:
     · ODI-4   — OxyDex   (per night, real oxydex-dsp.processNight)
     · rMSSD   — PulseDex (per night, real pulsedex-dsp time-domain HRV)
     · CGM-CV  — GlucoDex (per day,  real glucodex-dsp.analyze on day-split stream)

   Single-occasion test-retest reliability is the one-way random-effects
   intraclass correlation ICC(1,1) = σ²_between / (σ²_between + σ²_within), estimated
   by ANOVA over each subject's repeated occasions. The Spearman–Brown prophecy then
   gives the reliability of an average of m occasions and the minimum m that reaches
   a target reliability — the "minimum reliable recording length" per metric.

   Flat arc only: a stable latent per subject, so within-subject spread is genuine
   night-to-night biology + detector noise, NOT a planted trend. rMSSD/ODI are also
   re-computed on the LATENT targets (planted rMSSD, planted AHI) to show the real
   detector preserves the reliability structure (non-circular check).

   100% local. Reuses synth-gen.js + cohort-gen.js + the three real-DSP harness realms.
   ════════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var MET = ['odi', 'rmssd', 'cv'];
  var META = {
    odi: { label: 'ODI-4', node: 'OxyDex', unit: 'events/h', color: '#58A6FF', occ: 'night' },
    rmssd: { label: 'rMSSD', node: 'PulseDex', unit: 'ms', color: '#FFB84D', occ: 'night' },
    cv: { label: 'CGM-CV', node: 'GlucoDex', unit: '%', color: '#3DE0D0', occ: 'day' }
  };
  // subject -> { odi:[], rmssd:[], cv:[], odiLatent:[], rmssdLatent:[], age, baseAHI }
  var SUBJ = [];
  /* ∅ A job that THREW posts `{ type:'done', error }` with no `result` (cohort-worker.js), and this
     page advanced `pdone` and the progress bar over it, so the run finished as `done · N subjects`
     over a population quietly smaller than `total` with nothing beside it. Failed jobs are reduced
     COVERAGE, so they are ANNOTATED, not refused (CLAUDE.md §∅, owner ruling 2026-09-17). Same
     remedy as `qrs-yield-analysis.js`'s `JOB_ERRORS`. The array rides the checkpoint, so a resumed
     run reports the failures of the WHOLE population its rows came from, not just this session's.
     `PERDAY_ERRORS` counts the per-day refusals the worker names inside a successful job. */
  var JOB_ERRORS = [],
    PERDAY_ERRORS = 0;
  /* ∅ Row CW-1 F4: a CGM day under the worker's row floor left the split with no record, so this
     page could not count it. The worker names it now (`skipped: 'short-day'`), and a skipped day is
     reduced COVERAGE, so it is counted and annotated, never dropped. */
  var PERDAY_SKIPPED = 0;
  /* ∅ CGM rows whose stamp the worker could not read, by reason. Such a row belongs to no day and
     no night, so no other counter here can hold it: an export in another date format read the same
     as a patient with no CGM. */
  var CGM_UNREAD = {};
  /* ∅ A subject whose three arms ALL came back empty (row NI-1), and a latent night with no
     measured partner (row NI-2). Both are reduced COVERAGE, so both are counted and annotated. */
  var EMPTY_SUBJ = 0;
  var LATENT_UNPAIRED = 0;
  /* ∅ Row b97 F1: the admission test read "all three arms empty", not "admissible". A subject with
     one occasion on one arm entered `SUBJ`, then failed every `minNights` filter, so `nSubjects`
     read one more than the count every estimate in the table saw, and no counter named the gap.
     It carries an occasion, so `EMPTY_SUBJ` cannot hold it: that line says "measured on NO arm". */
  var INADMISSIBLE_SUBJ = 0;
  /* ∅ A job that came back with both results and no `meta.profile` gave no record and moved no
     count, so the counts beside N summed to less than the total. It gets a count of its own. */
  var NO_PROFILE_SUBJ = 0;
  function noProfile(oxyRes, iccRes) {
    return !!(oxyRes && oxyRes.result && iccRes && iccRes.result && !(oxyRes.result.meta && oxyRes.result.meta.profile));
  }
  /* Admissible = this subject reaches `minNights` occasions on an arm that a published estimate
     reads. Every ICC below filters each arm on that same floor, so a subject that clears it
     nowhere contributes to no estimate, and `nSubjects` must not count it. The latent arms are in
     the list because the non-circular note publishes their ICC too. */
  var ADMIT_ARMS = ['odi', 'rmssd', 'cv', 'odiLatent', 'rmssdLatent'];
  function admissible(rec) {
    return ADMIT_ARMS.some(function (a) {
      return (rec[a] || []).length >= minNights;
    });
  }
  var pend = new Map(),
    seq = 1;

  /* The annotation every status line carries: a run that lost jobs says so beside its N, and names
     the first reason a reader can act on. Silent when nothing failed. */
  function jobNote() {
    var p = [];
    if (JOB_ERRORS.length) p.push(JOB_ERRORS.length + ' job(s) FAILED and contributed no subject — first: ' + JOB_ERRORS[0]);
    if (PERDAY_ERRORS) p.push(PERDAY_ERRORS + ' CGM day(s) refused');
    if (PERDAY_SKIPPED) p.push(PERDAY_SKIPPED + ' CGM day(s) under the row floor');
    if (INADMISSIBLE_SUBJ) p.push(INADMISSIBLE_SUBJ + ' subject(s) reached ' + minNights + ' occasions on no arm');
    if (NO_PROFILE_SUBJ) p.push(NO_PROFILE_SUBJ + ' job(s) came back with no profile and contributed no subject');
    if (EMPTY_SUBJ) p.push(EMPTY_SUBJ + ' subject(s) measured on NO arm and carry no occasion');
    if (LATENT_UNPAIRED) p.push(LATENT_UNPAIRED + ' latent night(s) had no measured partner');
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

  // ── TWO Web-Worker pools: `oxy` (ODI-4 per night) + `iccpg` (rMSSD per night + CGM-CV per
  //   day). OxyDex and PulseDex collide on bare globals, so OxyDex must be its own realm; the
  //   lean `iccpg` kind runs PulseDex+GlucoDex (which coexist) off the main thread. True multicore.
  var oxyPool = [],
    iccPool = [];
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
  function bootKind(arr, kind, K) {
    arr.length = 0;
    var readies = [];
    for (var i = 0; i < K; i++) {
      (function () {
        var w = new Worker('cohort-worker.js');
        var rec = { w: w, ready: false, err: null, job: null, _res: null };
        arr.push(rec);
        readies.push(
          new Promise(function (r) {
            rec._res = r;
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
        w.postMessage({ type: 'init', kind: kind });
      })();
    }
    return Promise.race([
      Promise.all(readies),
      new Promise(function (r) {
        setTimeout(r, BOOT_LIMIT_MS);
      })
    ]);
  }
  /* A failed boot leaves no dead pool. `run` boots the pools only when one is empty, so a pool of
     workers that never got ready made every later click stop at "worker boot failed" until a reload.
     Each worker gets its stop, and an error in one stop does not keep the others. */
  function dropPools() {
    [oxyPool, iccPool].forEach(function (arr) {
      arr.forEach(function (rec) {
        try {
          rec.w.terminate();
        } catch {}
      });
      arr.length = 0;
    });
  }
  // the reason of each pool that has no ready worker, with the name of its realm
  function bootCauses() {
    return [
      ['OxyDex', oxyPool],
      ['PulseDex+GlucoDex', iccPool]
    ]
      .filter(function (p) {
        return !p[1].some(function (r) {
          return r.ready;
        });
      })
      .map(function (p) {
        return p[0] + ': ' + bootCause(p[1]);
      })
      .join(' · ');
  }
  function bootPools(K) {
    return Promise.all([bootKind(oxyPool, 'oxy', K), bootKind(iccPool, 'iccpg', K)]);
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
      var r = indexedDB.open('nicc_ckpt', 1);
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
      var l = JSON.parse(localStorage.getItem('nicc_lock') || 'null');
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
      localStorage.setItem('nicc_lock', JSON.stringify({ id: RUN_ID, ts: Date.now() }));
    } catch {}
  }
  function lockRelease() {
    try {
      var l = lockFresh();
      if (l && l.id === RUN_ID) localStorage.removeItem('nicc_lock');
    } catch {}
  }
  function fmtETA(sec) {
    if (!isFinite(sec) || sec < 0) return '—';
    var m = Math.floor(sec / 60),
      s = Math.round(sec % 60);
    return m ? m + 'm' + (s < 10 ? '0' : '') + s + 's' : s + 's';
  }

  // join one flat-arc subject's measured + latent series from the two pools (ICC treats each
  // metric's per-subject series independently, so no per-night pairing is required).
  /* Pairing tolerance for an ODI occasion against its planted night: the detector's `t0Ms` is the
     first VALID sample, so it sits a few minutes after the planted start, never an hour. */
  var NI_T0_TOL_MS = 3600000;
  /* The index in `list` nearest `t0` inside the tolerance and not already paired, else -1. An
     occasion with NO start (`null`) can never be paired — it is skipped, not matched by position. */
  function nearestT0(list, t0, used) {
    if (t0 == null) return -1;
    var best = -1,
      bestD = Infinity;
    for (var i = 0; i < list.length; i++) {
      if (used[i] || list[i] == null) continue;
      var d = Math.abs(list[i] - t0);
      if (d <= NI_T0_TOL_MS && d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  function measureFromResults(seed, oxyRes, iccRes) {
    if (!oxyRes || !oxyRes.result || !iccRes || !iccRes.result) return null;
    var prof = oxyRes.result.meta && oxyRes.result.meta.profile;
    if (!prof) return null;
    var gtN = (oxyRes.result.meta.groundTruth && oxyRes.result.meta.groundTruth.nights) || [];
    var rec = { seed: seed, age: prof.age, baseAHI: prof.baseAHI, sev: prof.osaSeverity, odi: [], rmssd: [], cv: [], odiLatent: [], rmssdLatent: [] };
    var on = oxyRes.result.oxy && oxyRes.result.oxy.score && oxyRes.result.oxy.score.nights;
    /* The key each measured occasion came from — the night start for ODI, the night number the
       worker carries for rMSSD. Kept beside the value so the latent arm can be PAIRED (row NI-2). */
    var odiT = [],
      rmN = [];
    (on || []).forEach(function (sc) {
      if (sc && sc.odi != null && isFinite(sc.odi)) {
        rec.odi.push(sc.odi);
        odiT.push(sc.t0Ms != null ? sc.t0Ms : null);
      }
    });
    (iccRes.result.pulse || []).forEach(function (pp) {
      var ps = pp.score || pp;
      if (ps && ps.rmssd != null && isFinite(ps.rmssd)) {
        rec.rmssd.push(ps.rmssd);
        rmN.push(ps.n != null ? ps.n : null);
      }
    });
    (iccRes.result.perDay || []).forEach(function (d) {
      if (d.cv != null && isFinite(d.cv)) rec.cv.push(d.cv);
      else if (d.error)
        PERDAY_ERRORS++; // the worker named this day's refusal; count it, do not drop it
      else if (d.skipped) PERDAY_SKIPPED++; // the worker named the floor that excluded this day
    });
    var unread = iccRes.result.cgmUnread || {};
    Object.keys(unread).forEach(function (k) {
      CGM_UNREAD[k] = (CGM_UNREAD[k] || 0) + unread[k]; // absence-ok: a tally of unread rows starts at a legal zero
    });
    /* ∅ The latent arms were filled from EVERY ground-truth night while the measured arms hold
       only the nights a detector actually scored, so the non-circular note compared two ICCs over
       DIFFERENT populations and read the difference as detector noise. Each latent value now needs
       its measured partner: ODI pairs on the night's own start (within an hour — the detector's
       `t0Ms` is the first VALID sample, not the planted one), rMSSD on the night number. A latent
       night with no partner contributes NO latent value and is counted. */
    var usedOdi = {};
    gtN.forEach(function (n) {
      if (n.ahiTruth != null) {
        var i = nearestT0(odiT, n.t0Ms, usedOdi);
        if (i >= 0) {
          usedOdi[i] = 1;
          rec.odiLatent.push(n.ahiTruth);
        } else LATENT_UNPAIRED++;
      }
      if (n.rmssdTarget != null) {
        if (n.n != null && rmN.indexOf(n.n) >= 0) rec.rmssdLatent.push(n.rmssdTarget);
        else LATENT_UNPAIRED++;
      }
    });
    return rec;
  }

  // ── split the continuous CGM stream into per-calendar-day CSVs (floating wall-clock) ──

  // ── ANOVA one-way random-effects ICC(1,1) over ragged subjects ──
  // Kernels single-sourced in analysis-stats.js (TEST-COVERAGE-ANALYSIS 2026-07-15) — known-answer
  // tested in dex-tests.js. Aliased here so call sites below are untouched; behavior is identical.
  function mean(a) {
    return a.length
      ? a.reduce(function (x, y) {
          return x + y;
        }, 0) / a.length
      : 0;
  }
  var iccOneWay = AnalysisStats.iccOneWay;
  // Spearman–Brown: reliability of an average of m occasions
  var sb = AnalysisStats.spearmanBrown;
  // minimum occasions to reach target reliability
  var minOcc = AnalysisStats.minOccForReliability;
  // The EXPORTED count. No number of occasions reaches a target when the ICC is zero or less, and
  // JSON writes that `Infinity` as a bare `null`, the token for "not computed". The export writes the
  // null itself, and `minOccReason` beside it says why.
  function occTarget(icc, target) {
    var k = minOcc(icc, target);
    return isFinite(k) ? k : null;
  }

  // ── run ──
  var minNights,
    targetSubj,
    RESULT = null;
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
  /* An error stops the run, and the page says so. A stopped run shows no result: the rows are those
     of a part of this run. */
  function runFailed(e) {
    setStatus('run stopped by an error: ' + (e && e.message ? e.message : String(e)), 'idle');
    clearResult();
    openDownloads(false);
  }
  /* The start and the end of a run. `run` calls `runEnd` in a `finally`, so each way out of a run
     (the worker boot stop, an error in a lane, an error in a figure, the normal end) stops the
     heartbeat, gives the lock back, frees the run button and hides the cancel button. Before, an
     error left the button disabled, and the boot stop left the cancel button on the page. */
  function runBegin() {
    lockBeat();
    $('run').disabled = true;
    return setInterval(lockBeat, 2000);
  }
  function runEnd(hb) {
    clearInterval(hb);
    lockRelease();
    $('run').disabled = false;
    if ($('cancel')) $('cancel').style.display = 'none';
  }
  /* The rows of the run before this one leave the page before the rows of this run arrive. The
     downloads stayed open during a run, and the CSV read the new, partial rows; the target field
     analysed them, because the old result object was still there. */
  function runStart() {
    clearResult();
    openDownloads(false);
  }
  function openDownloads(on) {
    ['dlCsv', 'dlStats', 'dlFig'].forEach(function (id) {
      $(id).disabled = !on;
    });
  }
  /* How the last run ended: `{ cancelled, total, finished }`. `total` is the count of subjects the
     seed scan found, and `finished` the count of work items with an answer. null until a run ends. */
  var RUN = null;
  function setRun(r) {
    RUN = r;
  }
  /* The resume test in one place, so a test can give it a checkpoint. Each count is a PRECONDITION:
     a checkpoint without one is refused and the run starts fresh. `jobErrors` is in the list too.
     A default of `[]` there published 0 failed jobs over a stretch that nobody counted (§∅). */
  function resumable(resumeCk, want) {
    return !!(
      resumeCk &&
      resumeCk.ver === want.ver &&
      resumeCk.targetSubj === want.targetSubj &&
      resumeCk.minNights === want.minNights &&
      AnalysisStats.workLeft(resumeCk.work) > 0 &&
      resumeCk.work.total === want.total &&
      Array.isArray(resumeCk.SUBJ) &&
      typeof resumeCk.perDayErrors === 'number' &&
      typeof resumeCk.perDaySkipped === 'number' &&
      resumeCk.cgmUnread != null &&
      typeof resumeCk.cgmUnread === 'object' &&
      typeof resumeCk.emptySubjects === 'number' &&
      typeof resumeCk.inadmissibleSubjects === 'number' &&
      typeof resumeCk.latentUnpaired === 'number' &&
      Array.isArray(resumeCk.jobErrors) &&
      typeof resumeCk.noProfileSubjects === 'number'
    );
  }
  async function runLocked(resumeCk) {
    CANCEL = false;
    if ($('cancel')) {
      $('cancel').style.display = '';
      $('cancel').disabled = false;
    }
    minNights = Math.max(3, Math.min(12, +$('minN').value || 5));
    targetSubj = Math.max(10, Math.min(100000, +$('nSubj').value || 40));
    var ver = genVer();
    var K = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
    setStatus('booting ' + K + '× OxyDex + ' + K + '× (PulseDex+GlucoDex) realms…', 'run');
    setProg(0);
    if (!oxyPool.length || !iccPool.length) await bootPools(K);
    var oxyRdy = oxyPool.filter(function (r) {
        return r.ready;
      }),
      iccRdy = iccPool.filter(function (r) {
        return r.ready;
      });
    if (!oxyRdy.length || !iccRdy.length) {
      // the reason comes first: `dropPools` empties the records that hold it
      var why = bootCauses();
      dropPools();
      setStatus('worker boot failed — ' + why, 'idle');
      return;
    }

    // scan flat-arc (stable) subjects with ≥minNights occasions — profiles only, deterministic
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
      if (pf && pf.arc === 'flat' && pf.nNights >= minNights) seeds.push(seed);
      seed++;
    }
    var total = seeds.length;

    runStart();
    var savedWork = null;
    if (resumable(resumeCk, { ver: ver, targetSubj: targetSubj, minNights: minNights, total: total })) {
      /* The refusal count is a RESUME PRECONDITION, not a defaulted field — see the same guard in
         `cgm-hrv-coupling-analysis.js`. A checkpoint from before this count existed carries the same
         `ver`, and a zero-default on that read would have published 0 refusals over a stretch that
         was never counted (CLAUDE.md §∅). Such a checkpoint is refused, and the run starts fresh. */
      SUBJ = resumeCk.SUBJ;
      JOB_ERRORS = resumeCk.jobErrors;
      PERDAY_ERRORS = resumeCk.perDayErrors;
      PERDAY_SKIPPED = resumeCk.perDaySkipped;
      CGM_UNREAD = resumeCk.cgmUnread;
      EMPTY_SUBJ = resumeCk.emptySubjects;
      INADMISSIBLE_SUBJ = resumeCk.inadmissibleSubjects;
      NO_PROFILE_SUBJ = resumeCk.noProfileSubjects;
      LATENT_UNPAIRED = resumeCk.latentUnpaired;
      savedWork = resumeCk.work;
      setStatus('resuming ' + (total - AnalysisStats.workLeft(savedWork)) + '/' + total + '…', 'run');
    } else {
      SUBJ = [];
      JOB_ERRORS = [];
      PERDAY_ERRORS = 0;
      PERDAY_SKIPPED = 0;
      CGM_UNREAD = {};
      EMPTY_SUBJ = 0;
      INADMISSIBLE_SUBJ = 0;
      NO_PROFILE_SUBJ = 0;
      LATENT_UNPAIRED = 0;
      await ckptClear();
    }

    var work = AnalysisStats.workQueue(total, savedWork),
      pdone = 0,
      t0 = performance.now();
    async function lane(oxyW, iccW) {
      while (!CANCEL) {
        var idx = work.take();
        if (idx == null) return;
        var s = seeds[idx];
        var pair = await Promise.all([runSeed(oxyW, s), runSeed(iccW, s)]);
        work.done(idx);
        pdone++;
        pair.forEach(function (m) {
          if (m && m.error) JOB_ERRORS.push(String(m.error));
        });
        var rec = measureFromResults(s, pair[0], pair[1]);
        /* ∅ A subject whose three arms all came back EMPTY carries no occasion, so it moved
           `nSubjects` without contributing one measurement to any ICC — the headline counted a
           population the estimates never saw. It leaves `SUBJ` and is counted beside N instead. */
        if (rec) {
          if (!rec.odi.length && !rec.rmssd.length && !rec.cv.length) EMPTY_SUBJ++;
          else if (!admissible(rec)) INADMISSIBLE_SUBJ++;
          else SUBJ.push(rec);
        } else if (noProfile(pair[0], pair[1])) NO_PROFILE_SUBJ++;
        var done = work.nDone();
        if (pdone % 4 === 0 || done === total) {
          var el = (performance.now() - t0) / 1000,
            rate = pdone / el;
          setProg(done / total);
          setStatus('subject ' + done + '/' + total + ' · ' + oxyRdy.length + '× · n=' + SUBJ.length + jobNote() + ' · ETA ' + fmtETA((total - done) / (rate || 1)), 'run');
          await new Promise(function (r) {
            setTimeout(r, 0);
          });
        }
        if (pdone % 48 === 0)
          ckptSave({
            ver: ver,
            targetSubj: targetSubj,
            minNights: minNights,
            work: work.state(),
            SUBJ: SUBJ,
            jobErrors: JOB_ERRORS,
            perDayErrors: PERDAY_ERRORS,
            perDaySkipped: PERDAY_SKIPPED,
            cgmUnread: CGM_UNREAD,
            emptySubjects: EMPTY_SUBJ,
            inadmissibleSubjects: INADMISSIBLE_SUBJ,
            noProfileSubjects: NO_PROFILE_SUBJ,
            latentUnpaired: LATENT_UNPAIRED,
            savedAt: Date.now()
          });
      }
    }
    var K2 = Math.min(oxyRdy.length, iccRdy.length),
      lanes = [];
    /* One lane with an error stops the other lanes, and the run waits for them. A lane that kept
       its subject after the lock was free would add rows to the next run. */
    var laneErr = null;
    function laneStopped(e) {
      if (!laneErr) laneErr = e;
      CANCEL = true;
    }
    for (var i = 0; i < K2; i++) lanes.push(lane(oxyRdy[i], iccRdy[i]).catch(laneStopped));
    await Promise.all(lanes);
    if (laneErr) throw laneErr;
    var elapsed = (performance.now() - t0) / 1000;
    if (!CANCEL) await ckptClear();
    else
      ckptSave({
        ver: ver,
        targetSubj: targetSubj,
        minNights: minNights,
        work: work.state(),
        SUBJ: SUBJ,
        jobErrors: JOB_ERRORS,
        perDayErrors: PERDAY_ERRORS,
        perDaySkipped: PERDAY_SKIPPED,
        cgmUnread: CGM_UNREAD,
        emptySubjects: EMPTY_SUBJ,
        inadmissibleSubjects: INADMISSIBLE_SUBJ,
        noProfileSubjects: NO_PROFILE_SUBJ,
        latentUnpaired: LATENT_UNPAIRED,
        savedAt: Date.now()
      });
    try {
      localStorage.setItem('nicc_ptPerSec', String(pdone / Math.max(0.001, elapsed)));
    } catch {}

    setProg(1);
    if ($('cancel')) $('cancel').style.display = 'none';
    setStatus((CANCEL ? 'cancelled — partial · ' : 'done · ') + SUBJ.length + ' subjects in ' + fmtETA(elapsed) + jobNote(), CANCEL || JOB_ERRORS.length ? 'idle' : 'done');
    try {
      updEta();
    } catch {}
    setRun({ cancelled: CANCEL, total: total, finished: work.nDone() });
    showRun();
  }
  /* The end of a run shows THIS run. A run with no subject has no analysis, so it removes the
     result of the run before it: the table, the cards, the note, the figures and the published
     object. Before, the page kept the last result under the status line "done · 0 subjects". */
  function showRun() {
    if (SUBJ.length) analyze();
    else clearResult();
    openDownloads(!!SUBJ.length);
  }
  function clearResult() {
    RESULT = null;
    try {
      window.NIGHTS_ICC = null;
    } catch {}
    ['tblBody', 'headline', 'curvesLeg', 'reproLeg'].forEach(function (id) {
      $(id).innerHTML = '';
    });
    $('ncNote').textContent = '—';
    ['curves', 'iccbars', 'repro'].forEach(function (id) {
      var cv = $(id);
      clearC(cv.getContext('2d'), cv.width, cv.height);
    });
  }
  /* The ICC of a kernel answer, or null. An arm where every value of every subject is equal has no
     spread, and so NO ICC. The kernel divides 0 by 0 there and its clamp keeps the NaN: the page
     printed "NaN" beside ∞, and the export named the arm `icc-not-positive`. */
  function iccOf(st) {
    return st && !st.noSpread && isFinite(st.icc) ? st.icc : null;
  }
  /* Why an arm has no ICC, or null when it has one. No kernel answer means that fewer than two
     subjects have two occasions. */
  function iccReason(st) {
    if (!st) return 'too-few-subjects';
    return iccOf(st) == null ? 'no-variance' : null;
  }
  /* The test for "no spread" is on the VALUES, before the page reads the kernel answer. A test for
     NaN does not find each case: for three subjects with 0.1, 0.1, 0.1 the mean rounds, the two sums
     of squares are not zero, and the kernel gives an ICC of 0.786 from rounding error only. */
  function noSpread(groups) {
    var lo = Infinity,
      hi = -Infinity;
    groups.forEach(function (a) {
      if (a.length < 2) return;
      var r = rangeOf(a);
      if (r.lo < lo) lo = r.lo;
      if (r.hi > hi) hi = r.hi;
    });
    return lo === hi;
  }
  /* One arm of the run: the kernel answer, and the count of subjects that the kernel keeps. The
     count is there also when the kernel gives no answer, so the export can name it. */
  function armOf(key) {
    var groups = SUBJ.map(function (s) {
      return s[key];
    }).filter(function (a) {
      return a.length >= minNights;
    });
    var st = iccOneWay(groups);
    if (st && noSpread(groups)) st.noSpread = true;
    var kept = groups.filter(function (a) {
      return a.length >= 2;
    }).length;
    return { st: st, subjects: kept };
  }

  // ── analyze ──
  function analyze() {
    var target = Math.max(0.5, Math.min(0.95, +$('tgt').value || 0.8));
    $('tgtEcho').textContent = target.toFixed(2);
    var stats = {},
      kept = {};
    MET.forEach(function (m) {
      var arm = armOf(m);
      stats[m] = arm.st;
      kept[m] = arm.subjects;
    });
    // latent (planted) ICC for the two metrics with a clean latent target
    var lat = {},
      latKept = {};
    ['odi', 'rmssd'].forEach(function (m) {
      var arm = armOf(m + 'Latent');
      lat[m] = arm.st;
      latKept[m] = arm.subjects;
    });

    // headline + table
    var tb = '',
      cards = '';
    MET.forEach(function (m) {
      var st = stats[m],
        mm = META[m];
      var icc = iccOf(st);
      var n75 = icc != null ? minOcc(icc, 0.75) : null,
        n80 = icc != null ? minOcc(icc, 0.8) : null,
        n90 = icc != null ? minOcc(icc, 0.9) : null;
      var nT = icc != null ? minOcc(icc, target) : null;
      tb +=
        '<tr>' +
        '<td><span class="chip" style="background:' +
        mm.color +
        '"></span>' +
        mm.label +
        '</td>' +
        '<td class="dim">' +
        mm.node +
        '</td>' +
        '<td class="num">' +
        (icc != null ? icc.toFixed(3) : '—') +
        '</td>' +
        '<td class="num">' +
        kept[m] +
        '</td>' +
        '<td class="num">' +
        (st ? st.N : '—') +
        '</td>' +
        '<td class="num">' +
        fmtN(n75) +
        '</td>' +
        '<td class="num">' +
        fmtN(n80) +
        '</td>' +
        '<td class="num">' +
        fmtN(n90) +
        '</td>' +
        '</tr>';
      cards +=
        '<div class="hcard"><div class="hl" style="color:' +
        mm.color +
        '">' +
        fmtN(nT) +
        '<span class="hu"> ' +
        mm.occ +
        (nT === 1 ? '' : 's') +
        '</span></div>' +
        '<div class="hk">' +
        mm.label +
        ' · min for ICC ≥ ' +
        target.toFixed(2) +
        '</div>' +
        '<div class="hs">single-' +
        mm.occ +
        ' ICC ' +
        (icc != null ? icc.toFixed(2) : '—') +
        '</div></div>';
    });
    $('tblBody').innerHTML = tb;
    $('headline').innerHTML = cards;

    // non-circular note
    var nc = '';
    ['odi', 'rmssd'].forEach(function (m) {
      /* Each ICC names its subjects. A latent value needs a measured partner and the reverse is
         not true, so the two filters on `minNights` can keep different subjects. */
      if (stats[m] && lat[m])
        nc += META[m].label + ': measured ICC ' + fmtIcc(iccOf(stats[m])) + ' (' + stats[m].k + ' subjects) vs latent ' + fmtIcc(iccOf(lat[m])) + ' (' + lat[m].k + ' subjects).  ';
    });
    $('ncNote').textContent = nc || '—';

    RESULT = {
      generated: new Date().toISOString(),
      target: target,
      minNights: minNights,
      nSubjects: SUBJ.length,
      // how the run ended; null when no run stands behind the rows
      cancelled: RUN ? RUN.cancelled : null,
      total: RUN ? RUN.total : null,
      finished: RUN ? RUN.finished : null,
      jobErrors: JOB_ERRORS.length,
      jobErrorFirst: JOB_ERRORS.length ? String(JOB_ERRORS[0]) : null,
      perDayErrors: PERDAY_ERRORS,
      perDaySkipped: PERDAY_SKIPPED,
      cgmUnread: CGM_UNREAD,
      emptySubjects: EMPTY_SUBJ,
      inadmissibleSubjects: INADMISSIBLE_SUBJ,
      noProfileSubjects: NO_PROFILE_SUBJ,
      latentUnpaired: LATENT_UNPAIRED,
      framing:
        'Test-retest reliability on STABLE (flat-arc) synthetic patients, 1–12-night longitudinal lane. Each occasion measured by the REAL detector (ODI-4 OxyDex / rMSSD PulseDex / CGM-CV GlucoDex day-split). ICC(1,1) one-way random effects; Spearman–Brown → minimum occasions per target. Latent ICC = same ANOVA on planted targets (non-circular detector check). Synthetic ground truth — certifies the reliability structure of the pipeline, not real-world clinical reliability.',
      metrics: {},
      latent: {}
    };
    MET.forEach(function (m) {
      /* Each arm keeps its key. An arm with no estimate has `icc1: null`, its count of subjects and
         a reason. Before, the key was absent, and a reader could not tell "no estimate" from "no
         such arm". */
      var st = stats[m];
      var icc = iccOf(st),
        why = iccReason(st);
      var occ = function (t) {
        return icc == null ? null : occTarget(icc, t);
      };
      RESULT.metrics[m] = {
        node: META[m].node,
        occasion: META[m].occ,
        unit: META[m].unit,
        icc1: icc == null ? null : +icc.toFixed(4),
        iccReason: why,
        subjects: kept[m],
        occasions: st ? st.N : null,
        medianOccPerSubject: st ? st.medianOcc : null,
        varBetween: st ? +st.varB.toFixed(4) : null,
        varWithin: st ? +st.varW.toFixed(4) : null,
        withinSD: st ? +st.withinSD.toFixed(3) : null,
        withinCVpct: st && st.withinCVpct != null ? +st.withinCVpct.toFixed(1) : null,
        minOcc: { 0.75: occ(0.75), '0.80': occ(0.8), '0.90': occ(0.9), target: occ(target) },
        minOccReason: why || (icc > 0 ? null : 'icc-not-positive')
      };
    });
    ['odi', 'rmssd'].forEach(function (m) {
      var li = iccOf(lat[m]);
      RESULT.latent[m] = { icc1: li == null ? null : +li.toFixed(4), iccReason: iccReason(lat[m]), subjects: latKept[m] };
    });

    drawCurves(stats, target);
    drawIcc(stats, target);
    drawRepro(stats);
    try {
      window.NIGHTS_ICC = RESULT;
    } catch {}
  }
  function fmtN(n) {
    return n == null ? '—' : isFinite(n) ? n : '∞';
  }
  function fmtIcc(v) {
    return v == null ? '—' : v.toFixed(2);
  }

  // ════════ figures ════════
  function clearC(ctx, w, h) {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0f141b';
    ctx.fillRect(0, 0, w, h);
  }
  function axes(ctx, P, w, h, xmin, xmax, ymin, ymax, xt, yt, xlab, ylab, xfmt, yfmt) {
    ctx.strokeStyle = 'rgba(255,255,255,.16)';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#6f8096';
    ctx.font = '11px ui-monospace,monospace';
    ctx.beginPath();
    ctx.moveTo(P, 12);
    ctx.lineTo(P, h - P);
    ctx.lineTo(w - 14, h - P);
    ctx.stroke();
    var i;
    for (i = 0; i <= xt; i++) {
      var xv = xmin + ((xmax - xmin) * i) / xt,
        px = P + ((w - P - 14) * i) / xt;
      ctx.fillStyle = '#6f8096';
      ctx.fillText(xfmt ? xfmt(xv) : Math.round(xv), px - 6, h - P + 16);
    }
    for (i = 0; i <= yt; i++) {
      var yv = ymin + ((ymax - ymin) * i) / yt,
        py = h - P - ((h - P - 12) * i) / yt;
      ctx.fillStyle = '#6f8096';
      ctx.fillText(yfmt ? yfmt(yv) : Math.round(yv), 8, py + 4);
      ctx.strokeStyle = 'rgba(255,255,255,.05)';
      ctx.beginPath();
      ctx.moveTo(P, py);
      ctx.lineTo(w - 14, py);
      ctx.stroke();
    }
    ctx.fillStyle = '#aab8cc';
    ctx.font = '11px ui-monospace,monospace';
    ctx.fillText(xlab, w / 2 - 40, h - 5);
    ctx.save();
    ctx.translate(13, h / 2 + 34);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(ylab, 0, 0);
    ctx.restore();
  }
  function drawCurves(stats, target) {
    var cv = $('curves'),
      ctx = cv.getContext('2d'),
      w = cv.width,
      h = cv.height,
      P = 46;
    clearC(ctx, w, h);
    var XMAX = 12;
    axes(
      ctx,
      P,
      w,
      h,
      1,
      XMAX,
      0,
      1,
      11,
      5,
      'occasions averaged (nights / days)',
      'reliability  ICC(m)',
      function (v) {
        return Math.round(v);
      },
      function (v) {
        return v.toFixed(1);
      }
    );
    var X = function (m) {
      return P + ((w - P - 14) * (m - 1)) / (XMAX - 1);
    };
    var Y = function (r) {
      return h - P - (h - P - 12) * r;
    };
    // target line
    ctx.strokeStyle = 'rgba(255,255,255,.30)';
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(P, Y(target));
    ctx.lineTo(w - 14, Y(target));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#9fb0c4';
    ctx.font = '10px ui-monospace';
    ctx.fillText('target ' + target.toFixed(2), w - 110, Y(target) - 5);
    MET.forEach(function (m) {
      var icc = iccOf(stats[m]);
      if (icc == null) return; // no arm, or an arm with no variance: no curve
      var col = META[m].color;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (var mm = 1; mm <= XMAX; mm++) {
        var r = sb(icc, mm);
        (mm === 1 ? ctx.moveTo : ctx.lineTo).call(ctx, X(mm), Y(r));
      }
      ctx.stroke();
      // single-occasion dot
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(X(1), Y(icc), 3.2, 0, 7);
      ctx.fill();
      // knee marker at min occasions for target
      var k = minOcc(icc, target);
      if (isFinite(k) && k <= XMAX) {
        var kx = X(k),
          ky = Y(sb(icc, k));
        ctx.strokeStyle = col;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(kx, h - P);
        ctx.lineTo(kx, ky);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(kx, ky, 4.2, 0, 7);
        ctx.fill();
        ctx.fillStyle = '#e6edf6';
        ctx.font = 'bold 11px ui-monospace';
        ctx.fillText(META[m].label + ' → ' + k, kx + 7, ky - 6);
      }
    });
    $('curvesLeg').innerHTML = MET.map(function (m) {
      var st = stats[m];
      return '<span class="chip" style="background:' + META[m].color + '"></span>' + META[m].label + (st ? ' (ICC₁=' + fmtIcc(iccOf(st)) + ')' : '');
    }).join(' &nbsp; ');
  }
  function drawIcc(stats, target) {
    var cv = $('iccbars'),
      ctx = cv.getContext('2d'),
      w = cv.width,
      h = cv.height;
    clearC(ctx, w, h);
    var P = 96,
      top = 26,
      rowH = 64,
      x0 = P,
      x1 = w - 130;
    ctx.font = '11px ui-monospace';
    ctx.fillStyle = '#6f8096';
    // scale ticks 0..1
    for (var t = 0; t <= 5; t++) {
      var gx = x0 + ((x1 - x0) * t) / 5;
      ctx.strokeStyle = 'rgba(255,255,255,.06)';
      ctx.beginPath();
      ctx.moveTo(gx, top - 6);
      ctx.lineTo(gx, top + rowH * MET.length);
      ctx.stroke();
      ctx.fillStyle = '#6f8096';
      ctx.fillText((t / 5).toFixed(1), gx - 7, top + rowH * MET.length + 16);
    }
    MET.forEach(function (m, i) {
      var st = stats[m];
      var y = top + i * rowH + 8,
        bh = 26,
        col = META[m].color;
      ctx.fillStyle = '#e6edf6';
      ctx.font = 'bold 13px ui-sans-serif,system-ui';
      ctx.fillText(META[m].label, 12, y + bh - 7);
      ctx.fillStyle = '#6f8096';
      ctx.font = '10px ui-monospace';
      ctx.fillText(META[m].node, 12, y + bh + 8);
      var icc = iccOf(st);
      if (icc == null) return; // no arm, or an arm with no variance: no bar
      // between (filled = ICC) + within fraction
      var bw = x1 - x0;
      ctx.fillStyle = 'rgba(255,255,255,.07)';
      rrect(ctx, x0, y, bw, bh, 5);
      ctx.fill();
      ctx.fillStyle = col;
      rrect(ctx, x0, y, bw * icc, bh, 5);
      ctx.fill();
      ctx.fillStyle = '#0b0e13';
      ctx.font = 'bold 12px ui-monospace';
      ctx.fillText(icc.toFixed(2), x0 + 8, y + bh - 8);
      // min-occasion annotation
      var k = minOcc(icc, target);
      ctx.fillStyle = '#aab8cc';
      ctx.font = '11px ui-monospace';
      ctx.textAlign = 'left';
      ctx.fillText('→ ' + (isFinite(k) ? k : '∞') + ' ' + META[m].occ + (k === 1 ? '' : 's'), x1 + 10, y + bh - 8);
    });
    ctx.fillStyle = '#9fb0c4';
    ctx.font = '11px ui-monospace';
    ctx.fillText('single-occasion ICC (filled = reliable share of variance)   ·   target ICC ≥ ' + target.toFixed(2), 12, top + rowH * MET.length + 16);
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
    if (n <= 3000) return { r: 2.0, a: 0.55 };
    if (n <= 15000) return { r: 1.2, a: 0.3 };
    if (n <= 40000) return { r: 0.8, a: 0.18 };
    return { r: 0.6, a: 0.11 };
  }
  function pdot(ctx, x, y, st) {
    if (st.r <= 0.8) {
      ctx.fillRect(x, y, 1, 1);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, st.r, 0, 7);
      ctx.fill();
    }
  }
  /* The least and the largest NUMBER of `vals`; Infinity and -Infinity when there is none. A loop,
     never `Math.min.apply`: the engine puts each argument on the stack, so a run of about 130,000
     occasions gave `RangeError`, and the page permits 100,000 subjects with 3 to 12 occasions each. */
  function rangeOf(vals) {
    var lo = Infinity,
      hi = -Infinity;
    for (var i = 0; i < vals.length; i++) {
      var v = vals[i];
      if (typeof v !== 'number') continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return { lo: lo, hi: hi };
  }
  function drawRepro(stats) {
    // per-subject mean ± night spread for rMSSD (the most labile metric) — visualizes within vs between
    var cv = $('repro'),
      ctx = cv.getContext('2d'),
      w = cv.width,
      h = cv.height,
      P = 46;
    clearC(ctx, w, h);
    var subs = SUBJ.filter(function (s) {
      return s.rmssd.length >= minNights;
    })
      .map(function (s) {
        return { vals: s.rmssd, m: mean(s.rmssd) };
      })
      .sort(function (a, b) {
        return a.m - b.m;
      });
    if (!subs.length) {
      ctx.fillStyle = '#6f8096';
      ctx.font = '12px ui-monospace';
      ctx.fillText('run to populate', 20, 40);
      return;
    }
    var allv = [];
    subs.forEach(function (s) {
      s.vals.forEach(function (v) {
        allv.push(v);
      });
    });
    var all = rangeOf(allv);
    var ymin = Math.max(0, Math.floor(all.lo / 5) * 5 - 2),
      ymax = Math.ceil(all.hi / 5) * 5 + 2;
    axes(
      ctx,
      P,
      w,
      h,
      1,
      subs.length,
      ymin,
      ymax,
      Math.min(subs.length - 1, 6),
      5,
      'subject (sorted by mean rMSSD)',
      'measured rMSSD (ms)',
      function () {
        return '';
      },
      function (v) {
        return Math.round(v);
      }
    );
    var X = function (i) {
      return P + (w - P - 14) * (subs.length <= 1 ? 0.5 : i / (subs.length - 1));
    };
    var Y = function (v) {
      return h - P - ((h - P - 12) * (v - ymin)) / (ymax - ymin);
    };
    var stR = ptStyle(subs.length);
    subs.forEach(function (s, i) {
      var x = X(i);
      ctx.strokeStyle = 'rgba(255,184,77,' + (stR.a * 0.6).toFixed(2) + ')';
      ctx.lineWidth = 1;
      ctx.beginPath();
      var own = rangeOf(s.vals);
      ctx.moveTo(x, Y(own.lo));
      ctx.lineTo(x, Y(own.hi));
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,184,77,' + stR.a.toFixed(2) + ')';
      s.vals.forEach(function (v) {
        pdot(ctx, x, Y(v), stR);
      });
      ctx.fillStyle = '#FFB84D';
      ctx.beginPath();
      ctx.arc(x, Y(s.m), subs.length > 3000 ? 1.4 : 3, 0, 7);
      ctx.fill();
    });
    var st = stats.rmssd;
    $('reproLeg').innerHTML =
      'Each column = one subject (vertical bar = night-to-night range, large dot = subject mean). ' +
      (st ? 'Between-subject SD ' + Math.sqrt(st.varB).toFixed(1) + ' ms vs within-subject (night) SD ' + st.withinSD.toFixed(1) + ' ms → ICC₁ ' + fmtIcc(iccOf(st)) + '.' : '');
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
  /* The rows of a cancelled run are a part of the planned subjects, and the file name says so. The
     JSON says it in `cancelled`; a CSV has no place for that field. */
  function csvName() {
    return 'nights-icc-results' + (RUN && RUN.cancelled ? '-partial' : '') + '.csv';
  }
  $('dlCsv').onclick = function () {
    var rows = [['seed', 'age', 'baseAHI', 'severity', 'metric', 'occasion_index', 'value']];
    SUBJ.forEach(function (s) {
      MET.forEach(function (m) {
        s[m].forEach(function (v, i) {
          rows.push([s.seed, s.age, s.baseAHI, s.sev, m, i, v]);
        });
      });
    });
    dl(
      csvName(),
      rows
        .map(function (r) {
          return r.join(',');
        })
        .join('\n'),
      'text/csv'
    );
  };
  $('dlStats').onclick = function () {
    dl('nights-icc-stats.json', JSON.stringify(RESULT, null, 2), 'application/json');
  };
  $('dlFig').onclick = function () {
    var a = $('curves'),
      b = $('iccbars'),
      c = $('repro'),
      gap = 16;
    var W = a.width + gap * 2,
      H = a.height + b.height + c.height + gap * 4;
    var out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    var ctx = out.getContext('2d');
    ctx.fillStyle = '#0c0f14';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(a, gap, gap);
    ctx.drawImage(b, gap, gap * 2 + a.height);
    ctx.drawImage(c, gap, gap * 3 + a.height + b.height);
    out.toBlob(function (bl) {
      var u = URL.createObjectURL(bl);
      var an = document.createElement('a');
      an.href = u;
      an.download = 'nights-icc-figures.png';
      an.click();
    }, 'image/png');
  };
  $('tgt').oninput = function () {
    if (RESULT) analyze();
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
    var rate = parseFloat(localStorage.getItem('nicc_ptPerSec'));
    if (rate && isFinite(rate) && rate > 0) e.textContent = '≈ ' + fmtETA(n / rate) + ' on this machine (' + rate.toFixed(0) + ' subj/s · ' + (navigator.hardwareConcurrency || '?') + ' cores)';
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
        setStatus('resuming previous run ' + (ck.work.total - AnalysisStats.workLeft(ck.work)) + '…', 'run');
        run(ck);
      } catch {}
    }
    tryResume();
  })();
})();
