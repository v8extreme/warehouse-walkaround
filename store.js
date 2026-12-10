/* Walk-around: lap storage on the phone (IndexedDB), so a lap can be any length and survives a reload or crash.
 * Photos live on disk, not in memory. Falls back to memory if the browser won't give us IndexedDB.
 * Stores:  laps  {id, state, order, stamp, receipt(Blob), ...}   shots {lap, n, blob}   sigs {lap, n, size, score, hash, tiny}
 * Lap states: 'recording' (interrupted if found at start-up) | 'review' (stopped, not sent yet) | 'sent' (uploaded / shared / saved)
 */
(function () {
  'use strict';
  var DB = 'wa_lap', mem = { laps: {}, shots: {}, sigs: {} }, useMem = false, dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      if (!window.indexedDB) return rej(new Error('no idb'));
      var r = indexedDB.open(DB, 1);
      r.onupgradeneeded = function () {
        var d = r.result;
        d.createObjectStore('laps', { keyPath: 'id' });
        d.createObjectStore('shots', { keyPath: ['lap', 'n'] });
        d.createObjectStore('sigs', { keyPath: ['lap', 'n'] });
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
      r.onblocked = function () { rej(new Error('blocked')); };
    }).catch(function (e) { useMem = true; return null; });
    return dbp;
  }
  function req(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  // run fn(stores...) in one transaction; resolves with fn's return (a request result or plain value) when the tx completes
  function tx(names, mode, fn) {
    return open().then(function (d) {
      if (!d) throw new Error('mem');
      return new Promise(function (res, rej) {
        var t = d.transaction(names, mode), st = names.map(function (n) { return t.objectStore(n); }), out;
        try { out = fn.apply(null, st); } catch (e) { try { t.abort(); } catch (x) {} return rej(e); }
        t.oncomplete = function () { res(out && out.result !== undefined && typeof out.onsuccess !== 'undefined' ? out.result : out); };
        t.onerror = function () { rej(t.error); }; t.onabort = function () { rej(t.error || new Error('aborted')); };
      });
    });
  }
  function range(lap) { return IDBKeyRange.bound([lap, 0], [lap, Infinity]); }

  var API = {
    isMemory: function () { return open().then(function () { return useMem; }); },

    /* ---- laps ---- */
    putLap: function (rec) {
      return open().then(function (d) { if (!d) { mem.laps[rec.id] = rec; return rec; } return tx(['laps'], 'readwrite', function (s) { return s.put(rec); }); });
    },
    getLap: function (id) {
      return open().then(function (d) { if (!d) return mem.laps[id] || null; return tx(['laps'], 'readonly', function (s) { return s.get(id); }).then(function (v) { return v || null; }); });
    },
    updateLap: function (id, patch) {
      return API.getLap(id).then(function (r) { if (!r) return null; Object.keys(patch).forEach(function (k) { r[k] = patch[k]; }); return API.putLap(r).then(function () { return r; }); });
    },
    listLaps: function () {
      return open().then(function (d) {
        if (!d) return Object.keys(mem.laps).map(function (k) { return mem.laps[k]; });
        return tx(['laps'], 'readonly', function (s) { return s.getAll(); });
      });
    },
    deleteLap: function (id) {
      return open().then(function (d) {
        if (!d) { delete mem.laps[id]; delete mem.shots[id]; delete mem.sigs[id]; return; }
        return tx(['laps', 'shots', 'sigs'], 'readwrite', function (l, s, g) { l.delete(id); s.delete(range(id)); g.delete(range(id)); });
      });
    },

    /* ---- shots ---- */
    addShot: function (lap, n, blob, sig) {
      var meta = { lap: lap, n: n, size: blob.size, score: sig.score, hash: sig.hash ? Array.prototype.slice.call(sig.hash) : null, tiny: sig.tiny || null };
      return open().then(function (d) {
        if (!d) { (mem.shots[lap] = mem.shots[lap] || {})[n] = blob; (mem.sigs[lap] = mem.sigs[lap] || {})[n] = meta; return; }
        return tx(['shots', 'sigs'], 'readwrite', function (s, g) { s.put({ lap: lap, n: n, blob: blob }); g.put(meta); });
      });
    },
    // signatures in capture order (no photo data)
    listSigs: function (lap) {
      function fix(a) { return a.map(function (m) { return { n: m.n, size: m.size, score: m.score, hash: m.hash ? Uint8Array.from(m.hash) : null, tiny: m.tiny }; }).sort(function (x, y) { return x.n - y.n; }); }
      return open().then(function (d) {
        if (!d) return fix(Object.keys(mem.sigs[lap] || {}).map(function (k) { return mem.sigs[lap][k]; }));
        return tx(['sigs'], 'readonly', function (g) { return g.getAll(range(lap)); }).then(fix);
      });
    },
    getShot: function (lap, n) {
      return open().then(function (d) {
        if (!d) return (mem.shots[lap] || {})[n] || null;
        return tx(['shots'], 'readonly', function (s) { return s.get([lap, n]); }).then(function (v) { return v ? v.blob : null; });
      });
    },
    deleteShots: function (lap, ns) {
      return open().then(function (d) {
        if (!d) { ns.forEach(function (n) { if (mem.shots[lap]) delete mem.shots[lap][n]; if (mem.sigs[lap]) delete mem.sigs[lap][n]; }); return; }
        return tx(['shots', 'sigs'], 'readwrite', function (s, g) { ns.forEach(function (n) { s.delete([lap, n]); g.delete([lap, n]); }); });
      });
    },

    /* a stopped lap that was uploaded / shared / saved: its photos can go when nobody is looking at it */
    markSent: function (id) {
      return API.getLap(id).then(function (r) { if (r && r.state !== 'recording') return API.updateLap(id, { state: 'sent', sentAt: Date.now() }); });
    },
    purgeSent: function (exceptId) {
      return API.listLaps().then(function (laps) {
        return laps.filter(function (l) { return l.state === 'sent' && l.id !== exceptId; }).reduce(function (p, l) { return p.then(function () { return API.deleteLap(l.id); }); }, Promise.resolve());
      });
    },

    /* ---- phone storage ---- */
    estimate: function () {
      try { if (navigator.storage && navigator.storage.estimate) return navigator.storage.estimate().then(function (e) { return { quota: e.quota, usage: e.usage }; }, function () { return null; }); } catch (e) {}
      return Promise.resolve(null);
    },
    persist: function () {
      try { if (navigator.storage && navigator.storage.persist) return navigator.storage.persist().catch(function () { return false; }); } catch (e) {}
      return Promise.resolve(false);
    }
  };
  window.WAStore = API;
})();
