/* Auto-upload to the Warehouse Watch Worker (Cloudflare Worker + R2).
 * Off unless a Worker URL and this phone's upload key are set. They are set ONCE on the phone by
 * opening the page with  #w=<worker-url>&k=<upload-key>  (saved in localStorage, then removed from the address bar).
 * No key lives in this public file. Failed uploads are queued in IndexedDB and retried when back online / next open.
 */
(function () {
  'use strict';
  var LS_URL = 'wa_worker_url', LS_KEY = 'wa_upload_key';
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k) || ''; if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} return ''; }

  // one-time setup from the link (also if the link is opened in an already-open tab)
  function readHash() {
    var h = location.hash.replace(/^#/, ''); if (!h) return;
    var q = {}; h.split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) q[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
    if (q.w && /^https?:\/\//.test(q.w)) ls(LS_URL, q.w.replace(/\/+$/, ''));
    if (q.k && q.k.length >= 16) ls(LS_KEY, q.k);
    if (q.w || q.k) {
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
      if (window.WAUpload && window.WAUpload.onFlushed) window.WAUpload.onFlushed(0);
    }
  }
  readHash();
  window.addEventListener('hashchange', readHash);

  function settings() { var c = window.WA_CONFIG || {}; return { url: (c.workerUrl || ls(LS_URL)).replace(/\/+$/, ''), key: ls(LS_KEY) }; }
  function configured() { var s = settings(); return !!(s.url && s.key); }

  /* ---- tiny IndexedDB queue ---- */
  var dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      var r = indexedDB.open('wa_upload', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('laps', { keyPath: 'id' }); };
      r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
    });
    return dbp;
  }
  function tx(mode, fn) { return db().then(function (d) { return new Promise(function (res, rej) { var t = d.transaction('laps', mode), s = t.objectStore('laps'), out = fn(s); t.oncomplete = function () { res(out && out.result !== undefined ? out.result : out); }; t.onerror = function () { rej(t.error); }; }); }); }
  function qPut(item) { return tx('readwrite', function (s) { return s.put(item); }); }
  function qDel(id) { return tx('readwrite', function (s) { return s.delete(id); }); }
  function qAll() { return tx('readonly', function (s) { return s.getAll(); }); }
  function qCount() { return tx('readonly', function (s) { return s.count(); }).catch(function () { return 0; }); }

  /* ---- transport ---- */
  var FATAL = { 400: 1, 401: 1, 403: 1, 409: 1, 413: 1, 415: 1 };
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function putOne(s, remoteId, name, body, type) {
    var tries = 0;
    function go() {
      tries++;
      return fetch(s.url + '/upload/' + encodeURIComponent(remoteId) + '/' + encodeURIComponent(name), {
        method: 'PUT', headers: { 'X-Upload-Key': s.key, 'Content-Type': type }, body: body
      }).then(function (r) {
        if (r.ok) return true;
        if (FATAL[r.status] || tries >= 3) { var er = new Error('HTTP ' + r.status); er.status = r.status; throw er; }
        return sleep(1000 * tries).then(go);
      }, function (e) { if (tries >= 3) throw e; return sleep(1000 * tries).then(go); });
    }
    return go();
  }
  function remoteIdFor(groupKey, receiptName) {
    if (/^LAP-\d{4}-\d{2}-\d{2}_\d{4}(-\d)?$/.test(groupKey)) return groupKey;
    var m = /^receipt_(\d{4}-\d{2}-\d{2}_\d{4})\.jpg$/.exec(receiptName || '');
    return 'LAP-' + (m ? m[1] : 'x');
  }
  // upload one lap: receipt first, stills, then done.json (marks the lap complete for the box)
  function sendLap(item, onProgress) {
    var s = settings(); if (!s.url || !s.key) return Promise.reject(new Error('not configured'));
    var all = (item.receipt ? [item.receipt] : []).concat(item.files), i = 0;
    var base = remoteIdFor(item.group, item.receipt && item.receipt.name), rid = item.rid || base;
    function next() {
      if (i >= all.length) {
        var done = { lap_id: rid, group: item.id, receipt: item.receipt ? item.receipt.name : null,
                     files: all.map(function (f) { return f.name; }), count: all.length, sent_at: new Date(item.queuedAt || Date.now()).toISOString() };
        return putOne(s, rid, 'done.json', JSON.stringify(done), 'application/json').catch(bump);
      }
      var f = all[i];
      return putOne(s, rid, f.name, f, 'image/jpeg').then(function () { i++; if (onProgress) onProgress(i, all.length); return next(); }, bump);
    }
    // 409 = another lap already used this minute's id -> move this lap to LAP-<ts>-2, -3 ... and start over
    function bump(e) {
      var n = rid === base ? 1 : +rid.slice(base.length + 1);
      if (e && e.status === 409 && n < 9) { rid = item.rid = base + '-' + (n + 1); i = 0; return next(); }
      throw e;
    }
    return next();
  }

  // queue id: unique per lap even when two laps share a minute / order #
  function qid(groupKey, receiptFile) { return groupKey + '|' + (receiptFile && receiptFile.lastModified || 0); }
  function uploadStills(groupKey, receiptFile, files, onProgress) {
    if (!configured()) return Promise.resolve(false);
    var item = { id: qid(groupKey, receiptFile), group: groupKey, receipt: receiptFile || null, files: files || [], queuedAt: Date.now() };
    return sendLap(item, onProgress).then(function () { return qDel(item.id).catch(function () {}).then(function () { return true; }); },
      function () { return qPut(item).catch(function () {}).then(function () { return false; }); });
  }

  var flushing = false;
  function flushQueue() {
    if (flushing || !configured()) return Promise.resolve(0);
    flushing = true; var sent = 0;
    return qAll().then(function (items) {
      return items.reduce(function (p, it) {
        return p.then(function () { return sendLap(it).then(function () { sent++; return qDel(it.id); }, function () { return qPut(it).catch(function () {}); }); });
      }, Promise.resolve());
    }).catch(function () {}).then(function () { flushing = false; if (sent && window.WAUpload.onFlushed) window.WAUpload.onFlushed(sent); return sent; });
  }
  window.addEventListener('online', function () { flushQueue(); });
  setTimeout(flushQueue, 3000);

  window.WAUpload = { configured: configured, uploadStills: uploadStills, flushQueue: flushQueue, queueCount: qCount,
                      dropQueued: function (groupKey, receiptFile) { return qDel(qid(groupKey, receiptFile)).catch(function () {}); }, remoteIdFor: remoteIdFor, onFlushed: null };
})();
