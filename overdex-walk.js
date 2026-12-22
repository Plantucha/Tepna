/*
 * overdex-walk.js — Tepna folder walker (recursive, fully local, UI-free)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * OverDex step 1 (brief Phase 10): drag-drop a DIRECTORY (nested allowed) or
 * folder-pick it; recurse every subfolder; collect a flat File[] each tagged
 * with its relative path. Pure browser, 100% local — no server, no network.
 * Two entry points cover both browser affordances:
 *   · fromDataTransfer(dt) → Promise<{ files: File[], refused: [{ path, reason }] }>  (drag-drop)
 *   · fromInput(fileList)  → File[]           (<input type=file webkitdirectory>)
 * Each returned File carries a `.relPath` (folder-relative) for display + a
 * stable de-dupe key. Hidden / system files (dotfiles, __MACOSX) are skipped.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';

  function isJunk(name) {
    return !name || name.charAt(0) === '.' || name === '__MACOSX' || /(^|\/)\.DS_Store$/i.test(name);
  }

  // Tag a File with a folder-relative path without mutating identity semantics.
  // A File that refuses the property keeps its path here. An assignment to it throws in strict mode, so a
  // field on the File itself is no fallback: one such File rejected the whole walk.
  var pathOf = new WeakMap();
  function tag(file, relPath) {
    try {
      Object.defineProperty(file, 'relPath', { value: relPath || file.name, configurable: true });
    } catch {
      pathOf.set(file, relPath || file.name);
    }
    return file;
  }
  function relOf(file) {
    return file.relPath || pathOf.get(file) || file.name;
  }

  // ── drag-drop: recurse the webkit Entry tree ────────────────────────────
  // mergePages accumulates the pages readEntries yields — the WHOLE directory listing, not just the
  // last page. Synchronous + exported so the paging invariant is unit-testable (the async readEntries
  // loop has no test seam): a directory of >100 entries pages at 100, and dropping any page silently
  // loses files. Each page is an array-like batch; concatenate in order.
  function mergePages(pages) {
    var all = [];
    for (var i = 0; i < pages.length; i++) {
      all = all.concat(Array.prototype.slice.call(pages[i]));
    }
    return all;
  }

  function readEntries(reader) {
    // readEntries returns AT MOST 100 entries per call — must loop until empty, keeping EVERY page.
    return new Promise(function (resolve, reject) {
      var pages = [];
      (function pump() {
        reader.readEntries(function (batch) {
          if (!batch.length) {
            resolve(mergePages(pages));
            return;
          }
          pages.push(batch);
          pump();
        }, reject);
      })();
    });
  }

  // ── a refusal is a RECORD, never an empty list (§∅) ────────────────────
  // The browser hands a DOMException and names it. A refused path leaves the walk beside the files,
  // as { path, reason }, so the caller files it and the manifest counts it.
  function reasonOf(err) {
    if (!err) return 'the browser refused the read and gave no reason';
    if (err.name) return err.name + (err.message ? ': ' + err.message : '');
    return String(err.message || err);
  }
  function nothing() {
    return { files: [], refused: [] };
  }
  function joinWalks(parts) {
    var out = { files: [], refused: [] };
    for (var i = 0; i < parts.length; i++) {
      out.files = out.files.concat(parts[i].files);
      out.refused = out.refused.concat(parts[i].refused);
    }
    return out;
  }

  function walkEntry(entry, prefix) {
    if (!entry) return Promise.resolve(nothing());
    if (isJunk(entry.name)) return Promise.resolve(nothing());
    var here = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isFile) {
      return new Promise(function (resolve) {
        entry.file(
          function (f) {
            resolve({ files: [tag(f, here)], refused: [] });
          },
          /* ∅ A FILE THE BROWSER REFUSES IS NOT AN ABSENT FILE. This arm resolved [], so a refused
             file left the walk with no name and no count, and every surface read the drop as if the
             file had never been there. The refusal now travels out of band beside the files. */
          function (e) {
            resolve({ files: [], refused: [{ path: here, reason: reasonOf(e) }] });
          }
        );
      });
    }
    if (entry.isDirectory) {
      return readEntries(entry.createReader()).then(
        function (children) {
          return Promise.all(
            children.map(function (c) {
              return walkEntry(c, here);
            })
          ).then(joinWalks);
        },
        /* One refused listing rejected the WHOLE walk, so a single unreadable folder lost every
           sibling the drop carried. The folder becomes one named refusal, and the walk keeps what it
           read. The caller still holds a rejection arm for a throw from the entry API itself. */
        function (e) {
          return { files: [], refused: [{ path: here + '/', reason: reasonOf(e) }] };
        }
      );
    }
    return Promise.resolve(nothing());
  }

  function fromDataTransfer(dt) {
    if (!dt) return Promise.resolve(nothing());
    var items = dt.items ? Array.prototype.slice.call(dt.items) : [];
    var entries = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var entry = it.webkitGetAsEntry ? it.webkitGetAsEntry() : null;
      if (entry) entries.push(entry);
    }
    if (entries.length) {
      return Promise.all(
        entries.map(function (e) {
          return walkEntry(e, '');
        })
      ).then(joinWalks);
    }
    // no entry API (or plain file drop) → fall back to the flat file list
    return Promise.resolve({ files: fromInput(dt.files), refused: [] });
  }

  // ── folder-pick: <input webkitdirectory> hands a flat list with
  //    webkitRelativePath already populated ────────────────────────────────
  function fromInput(fileList) {
    var files = fileList ? Array.prototype.slice.call(fileList) : [];
    var out = [];
    files.forEach(function (f) {
      var rel = f.webkitRelativePath || f.name;
      if (isJunk(f.name) || rel.split('/').some(isJunk)) return;
      out.push(tag(f, rel));
    });
    return out;
  }

  root.OverDexWalk = {
    fromDataTransfer: fromDataTransfer,
    fromInput: fromInput,
    relOf: relOf,
    tag: tag,
    mergePages: mergePages,
    /* Exported for the same reason as mergePages: the async recursion has no test seam, so the two
       sync pieces that carry a refusal out of it are pinned on their own. */
    joinWalks: joinWalks,
    reasonOf: reasonOf
  };
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
