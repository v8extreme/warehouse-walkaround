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
  function qGet(id) { return tx('readonly', function (s) { return s.get(id); }).catch(function () { return null; }); }
  function qAll() { return tx('readonly', function (s) { return s.getAll(); }); }
  function qCount() { return tx('readonly', function (s) { return s.count(); }).catch(function () { return 0; }); }

  var busy = {};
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
        var max = r.status === 429 ? 6 : 3;                    // 429 = "slow down": wait longer, try more
        if (FATAL[r.status] || tries >= max) { var er = new Error('HTTP ' + r.status); er.status = r.status; throw er; }
        return sleep((r.status === 429 ? 3000 : 1000) * tries).then(go);
      }, function (e) { if (tries >= 3) throw e; return sleep(1000 * tries).then(go); });
    }
    return go();
  }
  function remoteIdFor(groupKey, receiptName) {
    if (/^LAP-\d{4}-\d{2}-\d{2}_\d{4}(-\d)?$/.test(groupKey)) return groupKey;
    var m = /^receipt_(\d{4}-\d{2}-\d{2}_\d{4})\.jpg$/.exec(receiptName || '');
    return 'LAP-' + (m ? m[1] : 'x');
  }

  // A lap's files as {names[], get(i) -> Promise<File>}. Normal laps carry their Files; long laps ("lazy")
  // are read one photo at a time from the phone's lap storage (WAStore), so nothing big sits in memory
  // and the queue never holds a second copy of the photos.
  function sourceOf(item) {
    if (!item.lazy) {
      var all = (item.receipt ? [item.receipt] : []).concat(item.files || []);
      return Promise.resolve({ names: all.map(function (f) { return f.name; }), receiptName: item.receipt ? item.receipt.name : null, get: function (i) { return Promise.resolve(all[i]); } });
    }
    var St = window.WAStore; if (!St) return Promise.reject(new Error('no store'));
    return St.getLap(item.lazy.lapId).then(function (rec) {
      if (!rec) { var e = new Error('gone'); e.gone = true; throw e; }
      var names = [rec.receiptName].concat(item.lazy.items.map(function (x) { return x.name; }));
      return { names: names, receiptName: rec.receiptName, get: function (i) {
        if (i === 0) return Promise.resolve(new File([rec.receipt], rec.receiptName, { type: 'image/jpeg' }));
        var it = item.lazy.items[i - 1];
        return St.getShot(item.lazy.lapId, it.n).then(function (b) { if (!b) throw new Error('missing photo ' + it.name); return new File([b], it.name, { type: 'image/jpeg' }); });
      } };
    });
  }

  // upload one lap: receipt first, stills, then done.json (marks the lap complete for the box)
  function sendLap(item, onProgress) {
    var s = settings(); if (!s.url || !s.key) return Promise.reject(new Error('not configured'));
    return sourceOf(item).then(function (src) {
      var i = 0, base = remoteIdFor(item.group, src.receiptName), rid = item.rid || base, total = src.names.length;
      item.done = item.done || {};
      var sinceSave = 0;
      function save() { return item.lazy ? qPut(item).catch(function () {}) : Promise.resolve(); }
      function next() {
        while (i < total && item.done[src.names[i]]) i++;          // already on the server (resumed upload)
        if (i >= total) {
          var done = { lap_id: rid, group: item.group, receipt: src.receiptName, files: src.names, count: total, sent_at: new Date(item.queuedAt || Date.now()).toISOString() };
          return putOne(s, rid, 'done.json', JSON.stringify(done), 'application/json').catch(bump);
        }
        var k = i;
        return src.get(k).then(function (f) {
          return putOne(s, rid, src.names[k], f, 'image/jpeg');
        }).then(function () {
          item.done[src.names[k]] = 1; i = k + 1; if (onProgress) onProgress(Object.keys(item.done).length, total);
          return (++sinceSave % 5 === 0 ? save() : null);
        }).then(next, bump);
      }
      // 409 = another lap already used this minute's id -> move this lap to LAP-<ts>-2, -3 ... and start over
      function bump(e) {
        var n = rid === base ? 1 : +rid.slice(base.length + 1);
        if (e && e.status === 409 && n < 9) { rid = item.rid = base + '-' + (n + 1); i = 0; item.done = {}; return next(); }
        throw e;
      }
      return next().then(function () { return save(); });
    });
  }

  // queue id: unique per lap even when two laps share a minute / order #
  function qid(groupKey, receiptFile) { return groupKey + '|' + (receiptFile && receiptFile.lastModified || 0); }
  function finished(item) {
    return qDel(item.id).catch(function () {}).then(function () {
      if (item.lazy && window.WAStore) return window.WAStore.markSent(item.lazy.lapId).catch(function () {});
    });
  }
  // meta (optional): {lapId, items:[{n,name}]} for a long lap kept in phone storage; `files` are then only used for the count.
  function uploadStills(groupKey, receiptFile, files, onProgress, meta) {
    if (!configured()) return Promise.resolve(false);
    var item = meta && meta.lapId
      ? { id: 'lap|' + meta.lapId, group: groupKey, lazy: { lapId: meta.lapId, items: meta.items }, done: {}, queuedAt: Date.now() }
      : { id: qid(groupKey, receiptFile), group: groupKey, receipt: receiptFile || null, files: files || [], queuedAt: Date.now() };
    if (busy[item.id]) return Promise.resolve(false);
    busy[item.id] = 1;
    // long lap: queue first (keeping any progress an earlier try saved), so a crash mid-upload resumes where it stopped
    var pre = item.lazy ? qGet(item.id).then(function (old) { if (old) { item.done = old.done || {}; if (old.rid) item.rid = old.rid; } return qPut(item).catch(function () {}); }) : Promise.resolve();
    return pre.then(function () { return sendLap(item, onProgress); }).then(function () { return finished(item).then(function () { return true; }); },
      function (e) { if (e && e.gone) return qDel(item.id).catch(function () {}).then(function () { return false; });
                     return qPut(item).catch(function () {}).then(function () { return false; }); })
      .then(function (r) { delete busy[item.id]; return r; }, function (e) { delete busy[item.id]; throw e; });
  }

  var flushing = false;
  function flushQueue() {
    if (flushing || !configured()) return Promise.resolve(0);
    flushing = true; var sent = 0;
    return qAll().then(function (items) {
      return items.reduce(function (p, it) {
        return p.then(function () {
          if (busy[it.id]) return null;
          busy[it.id] = 1;
          return sendLap(it).then(function () { sent++; return finished(it); },
            function (e) { return (e && e.gone) ? qDel(it.id).catch(function () {}) : qPut(it).catch(function () {}); })
            .then(function () { delete busy[it.id]; }, function () { delete busy[it.id]; });
        });
      }, Promise.resolve());
    }).catch(function () {}).then(function () { flushing = false; if (sent && window.WAUpload.onFlushed) window.WAUpload.onFlushed(sent); return sent; });
  }
  window.addEventListener('online', function () { flushQueue(); });
  setTimeout(flushQueue, 3000);

  window.WAUpload = { configured: configured, uploadStills: uploadStills, flushQueue: flushQueue, queueCount: qCount,
                      dropQueued: function (groupKey, receiptFile) { return qDel(qid(groupKey, receiptFile)).catch(function () {}); },
                      dropQueuedLap: function (lapId) { return qDel('lap|' + lapId).catch(function () {}); }, remoteIdFor: remoteIdFor, onFlushed: null };
})();
