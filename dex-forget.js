/*
 * dex-forget.js — Tepna "erase all data on this device" (SECURITY-REMEDIATION F5)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * The single erase-all control for the Dex suite. Before this, each node's
 * "Clear" only reset the in-memory view (F5) and there was NO way to wipe the
 * union of health/identity data a user accumulates on a device: the unified
 * profile, each node's saved readings/settings, and the Integrator's IndexedDB
 * longitudinal store. This module owns:
 *
 *   · LOCAL_KEYS  — the canonical inventory of localStorage keys the Dex APPS
 *                   persist (health, identity, and app state). Kept beside the
 *                   storage-key inventory so a `dex-forget` gate leg can assert
 *                   it covers every key the app sources write (drift = RED).
 *   · ANALYSIS_KEYS / ANALYSIS_IDB — second tier (FOLLOWUPS §2): the standalone
 *                   research pages' (cgm-hrv-coupling, nights-icc, …) checkpoint
 *                   keys/DBs. The control never renders on those pages, but "erase
 *                   all data on THIS DEVICE" wipes them too (same origin). Kept
 *                   separate so the Dex-app inventory drift-guard stays scoped.
 *   · IDB_DBS     — the IndexedDB databases to delete (the Integrator store).
 *   · eraseAll()  — remove every LOCAL_KEY + ANALYSIS_KEY (+ DexProfile.LEGACY_KEYS
 *                   if loaded) and deleteDatabase() each IDB + analysis checkpoint.
 *                   removeItem is a no-op on an absent key → superset-safe union.
 *                   Returns { removed, kept, localStore, idb, idbOutcome, idbReport(), whenSettled(cb, ms) }.
 *                   `idb` names the delete REQUESTS; `idbReport()` names the OUTCOMES it can
 *                   prove (deleted / blocked / errored / unmeasured / unrequested), because deleteDatabase
 *                   is asynchronous and one open connection blocks it.
 *   · ensureControl(mount) — idempotently render the button + a "what's stored
 *                   here" disclosure into a panel, wired to confirm→erase→reload.
 *
 * DOM-free except ensureControl (guarded), so it loads in a worker/Node too.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';

  // localStorage keys the Dex apps persist. Grouped for auditability; every key
  // an app source writes must appear here (the dex-forget gate enforces it).
  var LOCAL_KEYS = [
    // unified identity
    'tepna_profile',
    // legacy per-node profile schemas (folded + deleted by dex-profile migrate; cleared here defensively)
    'oxydex_profile',
    'o2ring_profile',
    'ecgdex_profile',
    'ppgdex_profile',
    'pulsedex_profile',
    'glucodex_profile',
    'prof_age',
    'prof_sex',
    'prof_weight',
    'prof_height',
    'prof_sbp',
    'prof_dbp',
    'prof_vo2gt',
    'prof_hrmax',
    'prof_hrrest',
    'prof_elev',
    // per-node saved data / settings
    'hrvdex_rows_v1',
    'hrvdex_dashMode',
    // pre-tier dashboard modes that metric-registry.js getTier() reads and migrates forward, never deletes
    'oxydex_dashMode',
    'o2r_dashMode',
    'glucodex_meals',
    'glucodex_calib',
    'glucodex_dispUnit',
    'ppgdex_active',
    'ppgdex_site_declared',
    'ganglior_long_includeSynth',
    // F4 raw-recording cache (dropped; cleared for users who cached under a prior version)
    'oxydex_last_csv',
    'oxydex_last_name',
    'o2ring_last_csv',
    'o2ring_last_name',
    // display / UI state
    'dex_theme',
    'oxydex_theme',
    'o2ring_theme',
    'welltory_theme',
    'dex_depth_tier',
    'oxydex_collapse_v1',
    'o2ring_collapse_v1'
  ];
  // IndexedDB databases holding suite health data: the Integrator longitudinal store, and the
  // night-seal card keys that unseal sealed nights (night-seal.js DB_NAME).
  var IDB_DBS = ['ganglior_integrator', 'tepna-night-seal'];

  // FOLLOWUPS §2: the standalone research/analysis pages (cgm-hrv-coupling, hrv-confound,
  // nights-icc, sensor-trio-power, treatment-response) keep their OWN checkpoint state. The
  // erase control doesn't render on those pages, but "erase all data on THIS DEVICE" should
  // still wipe them (same origin). Second tier, kept separate from LOCAL_KEYS so the Dex-app
  // inventory drift-guard stays scoped to what the app sources write.
  var ANALYSIS_KEYS = ['cgmcpl_lock', 'cgmcpl_ptPerSec', 'hrvconf_lock', 'hrvconf_ptPerSec', 'nicc_lock', 'nicc_ptPerSec', 'striopwr_lock', 'striopwr_secPer500', 'txresp_lock', 'txresp_ptPerSec'];
  var ANALYSIS_IDB = ['cgmcpl_ckpt', 'hrvconf_ckpt', 'nicc_ckpt', 'striopwr_ckpt', 'txresp_ckpt', 'ganglior_cohort_pilot'];

  // The effective localStorage key set at erase time = LOCAL_KEYS ∪ DexProfile.LEGACY_KEYS
  // ∪ ANALYSIS_KEYS (a legacy key added to DexProfile but not mirrored here is caught by the
  // gate; unioning it keeps erase correct regardless).
  function _keys() {
    var out = LOCAL_KEYS.concat(ANALYSIS_KEYS);
    try {
      var lk = root.DexProfile && root.DexProfile.LEGACY_KEYS;
      if (lk && lk.length)
        lk.forEach(function (k) {
          if (out.indexOf(k) < 0) out.push(k);
        });
    } catch {}
    return out;
  }
  // Every IndexedDB database to delete on a full erase (Integrator store + analysis checkpoints).
  function _idbs() {
    return IDB_DBS.concat(ANALYSIS_IDB);
  }

  // How long a caller waits for the delete requests to settle before it reports what it knows.
  var SETTLE_MS = 5000;

  // Wipe every known key + delete the IndexedDB stores. Returns a summary.
  // opts.localStorage / opts.indexedDB override root's (a test seam; production passes nothing).
  //
  // ABSENCE IS NULL (CLAUDE.md §∅) — `IDBFactory.deleteDatabase` is ASYNCHRONOUS, and it is
  // BLOCKED for as long as one connection to that database stays open. That is the ordinary
  // two-tab case here, because `integrator-longitudinal.js` opens `ganglior_integrator` and
  // `night-seal.js` opens `tepna-night-seal`. The call therefore reports a REQUEST, and a
  // request is not a deletion. Each name starts at `null` (not settled), and only the request's
  // own `success` event moves it to `deleted`. `whenSettled(cb, ms)` gives the caller the
  // outcome it can prove, with a deadline, so a blocked erase is visible instead of silent.
  //
  // The returned `idb` keeps its old meaning for existing callers: the names the erase REQUESTED.
  function eraseAll(opts) {
    opts = opts || {};
    var removed = [],
      kept = [],
      idb = [];
    var ls = opts.localStorage;
    if (ls === undefined) {
      try {
        ls = root.localStorage;
      } catch {
        ls = null;
      }
    }
    if (ls) {
      _keys().forEach(function (k) {
        try {
          // The push follows the removal, so a `removeItem` that throws (a quota or a
          // security error) does not leave the key reported as removed.
          var had = ls.getItem(k) != null;
          ls.removeItem(k);
          /* ∅ Shrike 2515 A1 — the key is read back. A store that kept it, or threw, names the
             key in `kept`, and the button then never says "Erased" over it. */
          if (ls.getItem(k) != null) kept.push(k);
          else if (had) removed.push(k);
        } catch {
          kept.push(k);
        }
      });
    }
    var db = opts.indexedDB;
    if (db === undefined) {
      try {
        db = root.indexedDB;
      } catch {
        db = null;
      }
    }
    // name -> null (requested, not settled) | 'deleted' | 'blocked' | 'error' | 'unobservable'.
    // `blocked` is NOT terminal: the other tab can still close, and the delete then completes.
    var outcome = {},
      waiting = [],
      pending = 0,
      // A database this run could not even ask to delete: `deleteDatabase` threw, or no
      // `indexedDB` was reachable. Its data may still be on the device, so the run names it
      // and never lets it count as erased (Shrike 2080).
      unrequested = [];

    function report() {
      var out = { requested: idb.slice(), deleted: [], blocked: [], errored: [], unmeasured: [], unrequested: unrequested.slice(), settled: pending === 0 };
      idb.forEach(function (n) {
        var st = outcome[n];
        if (st === 'deleted') out.deleted.push(n);
        else if (st === 'blocked') out.blocked.push(n);
        else if (st === 'error') out.errored.push(n);
        else out.unmeasured.push(n); // null (still waiting) or 'unobservable' — never counted as deleted
      });
      return out;
    }
    function drain() {
      if (pending > 0) return;
      var cbs = waiting;
      waiting = [];
      cbs.forEach(function (cb) {
        try {
          cb(report());
        } catch {}
      });
    }
    function terminal(name, state) {
      if (outcome[name] === 'deleted' || outcome[name] === 'error') return; // first terminal state wins
      outcome[name] = state;
      pending--;
      drain();
    }
    // Hand the caller the outcome it can prove. `ms` bounds the wait, because a delete that
    // stays blocked never settles; at the deadline the unsettled names are `unmeasured`.
    function whenSettled(cb, ms) {
      if (typeof cb !== 'function') return report();
      if (pending === 0) {
        cb(report());
        return report();
      }
      var fired = false;
      var once = function () {
        if (fired) return;
        fired = true;
        cb(report());
      };
      waiting.push(once);
      try {
        if (typeof root.setTimeout === 'function') root.setTimeout(once, ms == null ? SETTLE_MS : ms);
      } catch {}
      return report();
    }

    if (db) {
      _idbs().forEach(function (name) {
        var req;
        try {
          req = db.deleteDatabase(name);
        } catch {
          // The request was never made, so the name is not in `requested`. It is not erased either.
          unrequested.push(name);
          outcome[name] = 'request-threw';
          return;
        }
        idb.push(name);
        if (!req || typeof req !== 'object') {
          // No request object to listen on (an old shim, or a test seam). The outcome is not
          // observable here, and that is a named absence, not a deletion.
          outcome[name] = 'unobservable';
          return;
        }
        outcome[name] = null;
        pending++;
        try {
          req.onsuccess = function () {
            terminal(name, 'deleted');
          };
          req.onerror = function () {
            terminal(name, 'error');
          };
          // `blocked` keeps the name pending: the holding tab can close and the delete can then run.
          req.onblocked = function () {
            if (outcome[name] == null) outcome[name] = 'blocked';
          };
        } catch {
          outcome[name] = 'unobservable';
          pending--;
        }
      });
    } else {
      _idbs().forEach(function (name) {
        unrequested.push(name);
        outcome[name] = 'no-indexeddb';
      });
    }
    return { removed: removed, kept: kept, localStore: ls ? 'read' : 'absent', idb: idb, idbOutcome: outcome, idbReport: report, whenSettled: whenSettled };
  }

  /* What the erase can prove, as the button states it. `res` is the `eraseAll` result and `rep`
     its settled database report. `complete` is true only when no key stayed, the page reached
     the local store, and every database left. The note names each part that stayed apart. */
  function eraseVerdict(res, rep) {
    var kept = (res && res.kept) || [],
      noStore = !res || res.localStore !== 'read',
      held = rep.blocked.concat(rep.unmeasured),
      failed = rep.errored.concat(rep.unrequested || []);
    var complete = !kept.length && !noStore && !held.length && !failed.length;
    if (complete) return { complete: true, note: null };
    var note =
      (noStore
        ? 'The page could not reach the local store of this browser, so it cannot tell whether your profile and settings left it. '
        : kept.length
          ? kept.length + ' saved key(s) stayed: ' + kept.join(', ') + '. The browser refused to remove them. '
          : 'Your profile and settings left the local store of this browser. ') +
      (held.length ? held.length + ' database(s) stayed: ' + held.join(', ') + '. Another tab holds them open. Close every other Tepna tab, then press the button again. ' : '') +
      (failed.length ? failed.length + ' database(s) could not be deleted: ' + failed.join(', ') + '. The browser refused or failed the delete. ' : '') +
      'The page did not reload, because the erase is not complete.';
    return { complete: false, note: note };
  }

  // Idempotently render the erase-all control into `mount` (a DOM element). Safe to
  // call on every panel re-render (it re-adds itself after an innerHTML wipe).
  function ensureControl(mount) {
    var doc = root.document;
    if (!doc || !mount || typeof mount.querySelector !== 'function') return;
    if (mount.querySelector('#dex-forget-ctl')) return; // already present this render

    var wrap = doc.createElement('div');
    wrap.id = 'dex-forget-ctl';
    wrap.style.cssText = 'margin-top:16px;padding-top:14px;border-top:1px solid rgba(255,255,255,.08)';

    var note = doc.createElement('div');
    note.style.cssText = 'font-size:11px;line-height:1.5;color:var(--text3,#6F8096);margin-bottom:8px';
    // Static, non-untrusted copy — .textContent for belt-and-suspenders.
    note.textContent =
      'Stored on this device only: your profile, each node’s saved readings and settings, the Integrator’s longitudinal history, and any analysis-tool checkpoints. Nothing leaves your browser.';

    var btn = doc.createElement('button');
    btn.id = 'dex-forget-btn';
    btn.type = 'button';
    btn.textContent = 'Erase all data on this device';
    btn.style.cssText = 'cursor:pointer;font-size:12px;font-weight:600;padding:7px 13px;border-radius:8px;background:rgba(255,90,90,.08);border:1px solid rgba(255,90,90,.35);color:#ff7a7a';
    btn.addEventListener('click', function () {
      var ok = true;
      try {
        ok = root.confirm('Erase ALL Tepna data on this device?\n\nThis removes your profile, every node’s saved readings, and the Integrator’s longitudinal history. It cannot be undone.');
      } catch {}
      if (!ok) return;
      try {
        btn.disabled = true;
        btn.textContent = 'Erasing…';
      } catch {}
      // The button states what the erase can prove. A database that another tab holds open is
      // NOT deleted, and the old control said "Erased" over that state and then reloaded.
      var res = eraseAll();
      var done = function (rep) {
        var verdict = eraseVerdict(res, rep);
        if (verdict.complete) {
          try {
            btn.textContent = 'Erased — reloading…';
          } catch {}
          try {
            root.location.reload();
          } catch {}
          return;
        }
        try {
          btn.disabled = false;
          btn.textContent = 'Erase all data on this device';
          note.textContent = verdict.note;
        } catch {}
      };
      if (res && typeof res.whenSettled === 'function') res.whenSettled(done, SETTLE_MS);
      else done({ requested: [], deleted: [], blocked: [], errored: [], unmeasured: [], unrequested: _idbs(), settled: true });
    });

    wrap.appendChild(note);
    wrap.appendChild(btn);
    mount.appendChild(wrap);
  }

  var DexForget = { LOCAL_KEYS: LOCAL_KEYS, IDB_DBS: IDB_DBS, ANALYSIS_KEYS: ANALYSIS_KEYS, ANALYSIS_IDB: ANALYSIS_IDB, eraseAll: eraseAll, eraseVerdict: eraseVerdict, ensureControl: ensureControl };
  root.DexForget = DexForget;
  if (typeof module !== 'undefined' && module.exports) module.exports = DexForget;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
