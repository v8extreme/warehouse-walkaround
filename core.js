/* Walk-around camera: pure logic (no DOM). Exposed as window.WACore. */
(function (root) {
  'use strict';

  var ORDER_RE = /^[A-Z]{1,12}-\d{1,10}$/;

  function normalizeOrder(s) {
    return String(s || '').trim().toUpperCase().replace(/[\s_]+/g, '-').replace(/[^A-Z0-9-]/g, '').replace(/-+/g, '-');
  }
  function validOrder(s) { return ORDER_RE.test(s); }

  /* ---------- time (America/New_York) ---------- */
  var nyFmt = null;
  function nyStamp(d) {
    if (!nyFmt) {
      nyFmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      });
    }
    var p = {};
    nyFmt.formatToParts(d || new Date()).forEach(function (x) { p[x.type] = x.value; });
    return p.year + '-' + p.month + '-' + p.day + '_' + p.hour + p.minute;
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fileName(order, stamp, n) { return order + '_' + stamp + '_walk_' + pad2(n) + '.jpg'; }
  // v4 naming: optional order -> <ORDER>; otherwise temporary lap id LAP-<stamp>
  function lapKey(order, stamp) { return (order || '').trim() ? order.trim() : 'LAP-' + stamp; }
  // width: digits to pad to (2 normally, 3 for laps of 100+ stills so names sort in order)
  function lapFileName(order, stamp, n, width) {
    var s = String(n); while (s.length < (width || 2)) s = '0' + s;
    return lapKey(order, stamp) + '_walk_' + s + '.jpg';
  }
  function nameWidth(total) { return total >= 100 ? 3 : 2; }
  function receiptFileName(stamp) { return 'receipt_' + stamp + '.jpg'; }
  function zipFileName(order, stamp) { return lapKey(order, stamp) + '.zip'; }

  /* ---------- image analysis (grayscale arrays) ---------- */
  // RGBA ImageData.data -> Uint8Array gray
  function toGray(rgba, w, h) {
    var g = new Uint8Array(w * h);
    for (var i = 0, j = 0; i < g.length; i++, j += 4) {
      g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
    }
    return g;
  }

  // Variance of the 4-neighbour Laplacian. High = sharp, low = blurry/flat.
  function laplacianVariance(g, w, h) {
    var sum = 0, sum2 = 0, n = 0;
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        var l = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i];
        sum += l; sum2 += l * l; n++;
      }
    }
    if (!n) return 0;
    var mean = sum / n;
    return sum2 / n - mean * mean;
  }

  // Area-average resize of a gray image.
  function resizeGray(g, w, h, nw, nh) {
    var out = new Uint8Array(nw * nh);
    for (var y = 0; y < nh; y++) {
      var y0 = Math.floor(y * h / nh), y1 = Math.max(y0 + 1, Math.floor((y + 1) * h / nh));
      for (var x = 0; x < nw; x++) {
        var x0 = Math.floor(x * w / nw), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w / nw));
        var s = 0, c = 0;
        for (var yy = y0; yy < y1; yy++) for (var xx = x0; xx < x1; xx++) { s += g[yy * w + xx]; c++; }
        out[y * nw + x] = s / c;
      }
    }
    return out;
  }

  // 64-bit difference hash as Uint8Array of 0/1 (9x8 -> 8x8 comparisons).
  function dHash(g, w, h) {
    var s = resizeGray(g, w, h, 9, 8), bits = new Uint8Array(64), k = 0;
    for (var y = 0; y < 8; y++) for (var x = 0; x < 8; x++) bits[k++] = s[y * 9 + x] > s[y * 9 + x + 1] ? 1 : 0;
    return bits;
  }
  function hamming(a, b) { var d = 0; for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) d++; return d; }

  var TW = 32, TH = 24;
  function tiny(g, w, h) { return resizeGray(g, w, h, TW, TH); }
  function meanAbsDiff(a, b) { var s = 0; for (var i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; }

  function percentile(arr, p) {
    var s = arr.slice().sort(function (a, b) { return a - b; });
    return s[Math.min(s.length - 1, Math.floor(p * s.length))];
  }

  /* ---------- frame filter: adaptive blur + near-duplicate ---------- */
  function FrameFilter(opts) {
    opts = opts || {};
    this.minSharp = opts.minSharp != null ? opts.minSharp : 6;      // absolute floor
    this.ratio = opts.ratio != null ? opts.ratio : 0.55;            // of recent "good" level
    this.window = opts.window || 14;
    this.warmup = opts.warmup || 3;
    this.dupHamming = opts.dupHamming != null ? opts.dupHamming : 5; // <= this AND
    this.dupMad = opts.dupMad != null ? opts.dupMad : 7;            // < this => duplicate
    this.history = [];
    this.last = null;
  }
  FrameFilter.prototype.threshold = function () {
    if (this.history.length < this.warmup) return this.minSharp;
    return Math.max(this.minSharp, this.ratio * percentile(this.history, 0.7));
  };
  // g = gray pixels (about 192px wide). Returns {keep, reason, score, thr, ham, mad}
  FrameFilter.prototype.evaluate = function (g, w, h) {
    var score = laplacianVariance(g, w, h), thr = this.threshold();
    this.history.push(score);
    if (this.history.length > this.window) this.history.shift();
    var res = { keep: false, reason: '', score: score, thr: thr, ham: null, mad: null };
    if (score < thr) { res.reason = 'blur'; return res; }
    var hash = dHash(g, w, h), t = tiny(g, w, h);
    res.hash = hash; res.tiny = t;
    if (this.last) {
      res.ham = hamming(hash, this.last.hash);
      res.mad = meanAbsDiff(t, this.last.tiny);
      if (res.ham <= this.dupHamming && res.mad < this.dupMad) { res.reason = 'dup'; return res; }
    }
    this.last = { hash: hash, tiny: t };
    res.keep = true; res.reason = 'ok';
    return res;
  };

  // Pick the filter back up after a reload: last kept signature + recent sharpness scores.
  FrameFilter.prototype.resume = function (lastSig, scores) {
    this.history = (scores || []).slice(-this.window);
    this.last = lastSig && lastSig.hash && lastSig.tiny ? { hash: lastSig.hash, tiny: lastSig.tiny } : null;
  };

  /* ---------- thinning a long lap (same thresholds as the live filter) ---------- */
  // sigs: [{n, score, hash, tiny}] in capture order. Returns {keep:[n..], drop:[{n, reason}]}.
  // loosen: 1 = same thresholds as live capture; >1 = stricter (used for very long laps / low storage).
  // Never drops the first or last shot and never goes below minKeep shots.
  function thinShots(sigs, opts) {
    opts = opts || {};
    var f = new FrameFilter(), L = Math.max(1, opts.loosen || 1), look = opts.lookback || 3, minKeep = opts.minKeep != null ? opts.minKeep : 15;
    var ratio = Math.min(0.8, f.ratio * (1 + (L - 1) * 0.5)), dh = Math.round(f.dupHamming * L), dm = f.dupMad * L, win = f.window;
    var keep = [], drop = [], keptSigs = [];
    for (var i = 0; i < sigs.length; i++) {
      var g = sigs[i], edge = i === 0 || i === sigs.length - 1, reason = '';
      if (!edge) {
        var lo = Math.max(0, i - win), hi = Math.min(sigs.length, i + win + 1), around = [];
        for (var j = lo; j < hi; j++) around.push(sigs[j].score);
        var thr = Math.max(f.minSharp, ratio * percentile(around, 0.7));
        if (g.score < thr) reason = 'blur';
        else {
          for (var k = keptSigs.length - 1; k >= Math.max(0, keptSigs.length - look); k--) {
            if (hamming(g.hash, keptSigs[k].hash) <= dh && meanAbsDiff(g.tiny, keptSigs[k].tiny) < dm) { reason = 'dup'; break; }
          }
        }
        if (reason && sigs.length - drop.length - 1 < minKeep) reason = '';
      }
      if (reason) drop.push({ n: g.n, reason: reason }); else { keep.push(g.n); keptSigs.push(g); }
    }
    return { keep: keep, drop: drop };
  }

  /* ---------- phone storage level (pure; app feeds it navigator.storage.estimate()) ---------- */
  // est: {quota, usage} in bytes. Returns {level:'ok'|'low'|'critical', freeMB, msg}
  function storageLevel(est, opts) {
    opts = opts || {};
    var lowMB = opts.lowMB || 300, critMB = opts.critMB || 60;
    if (!est || !est.quota) return { level: 'ok', freeMB: null, msg: '' };
    var free = Math.max(0, (est.quota - (est.usage || 0)) / 1048576), mb = Math.round(free);
    if (free < critMB) return { level: 'critical', freeMB: mb, msg: 'Phone storage is full (about ' + mb + ' MB left). Stopping so nothing is lost.' };
    if (free < lowMB) return { level: 'low', freeMB: mb, msg: 'Phone storage is low (about ' + mb + ' MB left). Tap STOP soon, then send and clear the lap.' };
    return { level: 'ok', freeMB: mb, msg: '' };
  }

  /* ---------- tiny ZIP writer (store, no compression) ---------- */
  var crcTable = null;
  function crc32(u8) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) crc = crcTable[(crc ^ u8[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  // entries: [{name:string, data:Uint8Array}] -> Blob
  function makeZip(entries, when) {
    var d = when || new Date();
    var dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    var dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    var enc = new TextEncoder(), parts = [], central = [], offset = 0;
    entries.forEach(function (e) {
      var name = enc.encode(e.name), crc = crc32(e.data), size = e.data.length;
      var lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint16(8, 0, true); lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true);
      lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      parts.push(lh.buffer, name, e.data);
      var ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, size, true); ch.setUint32(24, size, true);
      ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
      central.push(ch.buffer, name);
      offset += 30 + name.length + size;
    });
    var cdSize = 0; central.forEach(function (p) { cdSize += p.byteLength != null ? p.byteLength : p.length; });
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [end.buffer]), { type: 'application/zip' });
  }

  // Incremental CRC so big files can be read in pieces.
  function crc32Update(crc, u8) {
    crc32(new Uint8Array(0));  // builds the table
    for (var i = 0; i < u8.length; i++) crc = crcTable[(crc ^ u8[i]) & 0xFF] ^ (crc >>> 8);
    return crc;
  }
  // entries: [{name, blob}] -> Promise<Blob>. Reads ONE file at a time (for its CRC) and puts the original
  // disk-backed Blob into the zip, so a 300+ photo lap never sits in memory all at once.
  function makeZipBlobs(entries, when, onProgress) {
    var d = when || new Date();
    var dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    var dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    var enc = new TextEncoder(), parts = [], central = [], offset = 0, i = 0;
    function one() {
      if (i >= entries.length) {
        var cdSize = 0; central.forEach(function (p) { cdSize += p.byteLength != null ? p.byteLength : p.length; });
        var end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
        end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
        return Promise.resolve(new Blob(parts.concat(central, [end.buffer]), { type: 'application/zip' }));
      }
      var e = entries[i++];
      return e.blob.arrayBuffer().then(function (ab) {
        var u8 = new Uint8Array(ab), crc = (crc32Update(0xFFFFFFFF, u8) ^ 0xFFFFFFFF) >>> 0, size = u8.length, name = enc.encode(e.name);
        var lh = new DataView(new ArrayBuffer(30));
        lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
        lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
        lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true);
        parts.push(lh.buffer, name, e.blob);
        var ch = new DataView(new ArrayBuffer(46));
        ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
        ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true);
        ch.setUint32(16, crc, true); ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
        central.push(ch.buffer, name);
        offset += 30 + name.length + size;
        if (onProgress) onProgress(i, entries.length);
        return one();
      });
    }
    return one();
  }
  // Split a bundle into zips of at most maxBytes each (sizes[0] is the receipt: it is always first, in part 1).
  // Returns [[index,...], ...]. One part when it all fits.
  function planZipParts(sizes, maxBytes) {
    var parts = [[]], cur = 0;
    for (var i = 0; i < sizes.length; i++) {
      var last = parts[parts.length - 1];
      if (last.length && cur + sizes[i] > maxBytes) { parts.push([]); cur = 0; last = parts[parts.length - 1]; }
      last.push(i); cur += sizes[i];
    }
    return parts;
  }
  function zipPartName(base, part, total) { return total <= 1 ? base + '.zip' : base + '_part' + part + 'of' + total + '.zip'; }

  root.WACore = {
    thinShots: thinShots, storageLevel: storageLevel, makeZipBlobs: makeZipBlobs, planZipParts: planZipParts, zipPartName: zipPartName, crc32Update: crc32Update, nameWidth: nameWidth,
    normalizeOrder: normalizeOrder, validOrder: validOrder, nyStamp: nyStamp, fileName: fileName, lapKey: lapKey, lapFileName: lapFileName, receiptFileName: receiptFileName, zipFileName: zipFileName,
    toGray: toGray, laplacianVariance: laplacianVariance, resizeGray: resizeGray, dHash: dHash,
    hamming: hamming, tiny: tiny, meanAbsDiff: meanAbsDiff, FrameFilter: FrameFilter,
    crc32: crc32, makeZip: makeZip
  };
})(typeof window !== 'undefined' ? window : globalThis);
