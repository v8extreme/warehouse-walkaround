/* Walk-around camera - UI + capture loop. Needs config.js and core.js loaded first. */
(function () {
  'use strict';
  var C = window.WACore, CFG = window.WA_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var el = {
    setup: $('setup'), run: $('run'), review: $('review'), order: $('order'), recent: $('recent'), msg: $('msg'),
    snap: $('snap'), still: $('still'), receiptTag: $('receipt-tag'), sides: $('sides'), shutter: $('shutter'), receiptActions: $('receipt-actions'), retake: $('retake'), next: $('next'), video: $('video'), flash: $('flash'), tag: $('order-tag'), count: $('count'), cue: $('cue'),
    hint: $('hint'), stop: $('stop'), revCount: $('rev-count'), revOrder: $('rev-order'), thumbs: $('thumbs'),
    revMsg: $('rev-msg'), send: $('send'), zip: $('zip'), again: $('again'), clear: $('clear'), confirm: $('confirm'), yes: $('yes'), no: $('no'), cap: $('cap'), ana: $('ana')
  };

  var S = { running: false, order: '', stamp: '', shots: [], files: [], filter: null, stream: null, timer: null,
            intervalMs: CFG.intervalMs, wakeLock: null, audio: null, skipped: { blur: 0, dup: 0 }, log: [], urls: [], mode: '', receiptBlob: null, receiptStamp: '', receiptFile: null, receiptUrl: '', bundle: [] };

  /* ---------- helpers ---------- */
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) {} return null; }
  function show(name) { ['setup', 'run', 'review'].forEach(function (n) { el[n].hidden = n !== name; }); }
  function say(node, t) { node.textContent = t || ''; }
  function vibrate(p) { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) {} }
  function beep(freq, times) {
    try {
      var a = S.audio; if (!a) return;
      for (var i = 0; i < times; i++) {
        var o = a.createOscillator(), g = a.createGain(), t = a.currentTime + i * 0.3;
        o.frequency.value = freq; o.connect(g); g.connect(a.destination);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
        o.start(t); o.stop(t + 0.25);
      }
    } catch (e) {}
  }
  var flashT = null;
  function flash(cls) { el.flash.className = cls; clearTimeout(flashT); flashT = setTimeout(function () { el.flash.className = ''; }, 140); }
  var hintT = null;
  function hint(t) { say(el.hint, t); clearTimeout(hintT); hintT = setTimeout(function () { say(el.hint, ''); }, 1200); }

  /* ---------- setup screen ---------- */
  function recent() { try { return JSON.parse(ls('wa_recent') || '[]'); } catch (e) { return []; } }
  function renderRecent() {
    el.recent.innerHTML = '';
    recent().forEach(function (o) {
      var b = document.createElement('button'); b.textContent = o;
      b.onclick = function () { el.order.value = o; say(el.msg, ''); };
      el.recent.appendChild(b);
    });
  }
  function remember(o) { var r = recent().filter(function (x) { return x !== o; }); r.unshift(o); ls('wa_recent', JSON.stringify(r.slice(0, 6))); }
  el.order.addEventListener('input', function () { var p = el.order.selectionStart; el.order.value = C.normalizeOrder(el.order.value); say(el.msg, ''); });
  var sp = document.querySelectorAll('.speed button');
  function setSpeed(ms) { S.intervalMs = ms; ls('wa_ms', String(ms)); sp.forEach(function (b) { b.classList.toggle('on', +b.dataset.ms === ms); }); }
  sp.forEach(function (b) { b.onclick = function () { setSpeed(+b.dataset.ms); }; });
  var savedMs = +ls('wa_ms'); if (savedMs >= 1000 && savedMs <= 2000) setSpeed(savedMs); else setSpeed(CFG.intervalMs);
  renderRecent();

  // small auto-upload status line on the start screen
  function refreshUpl() {
    var u = window.WAUpload, n = document.getElementById('upl');
    if (!u || !n) return;
    if (!u.configured()) { n.hidden = true; return; }
    u.queueCount().then(function (q) { n.hidden = false; n.textContent = 'Auto-upload on' + (q ? ' · ' + q + ' waiting' : ''); });
  }
  if (window.WAUpload) window.WAUpload.onFlushed = refreshUpl;
  refreshUpl();

  var secureOk = window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia;
  if (!secureOk) { say(el.msg, 'Camera needs a secure (https) link.'); }

  /* ---------- wake lock ---------- */
  function getWake() {
    if (!S.running || !('wakeLock' in navigator)) return;
    navigator.wakeLock.request('screen').then(function (l) {
      S.wakeLock = l; l.addEventListener('release', function () { if (S.wakeLock === l) S.wakeLock = null; });
    }).catch(function () {});
  }
  function dropWake() { try { if (S.wakeLock) S.wakeLock.release(); } catch (e) {} S.wakeLock = null; }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && S.running && !S.wakeLock) getWake(); });

  /* ---------- camera ---------- */
  function cameraError(err) {
    var n = err && err.name;
    say(el.msg, n === 'NotAllowedError' || n === 'SecurityError' ? 'Camera blocked. Tap the lock icon → Allow camera.' :
                n === 'NotFoundError' || n === 'OverconstrainedError' ? 'No camera found.' :
                n === 'NotReadableError' ? 'Camera busy. Close other apps.' : 'Camera error: ' + (n || 'unknown'));
  }
  function openCamera() {
    return navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: CFG.idealWidth }, height: { ideal: CFG.idealHeight } },
      audio: false
    });
  }
  function unlockAudio() { try { var AC = window.AudioContext || window.webkitAudioContext; if (AC) { S.audio = S.audio || new AC(); S.audio.resume(); } } catch (e) {} }

  /* ---------- step 1: SNAP RECEIPT ---------- */
  el.snap.onclick = function () {
    if (!secureOk) { say(el.msg, 'Camera needs a secure (https) link.'); return; }
    unlockAudio();
    say(el.msg, 'Starting camera…'); el.snap.disabled = true;
    openCamera().then(function (stream) {
      el.snap.disabled = false; say(el.msg, '');
      S.stream = stream; S.mode = 'receipt';
      el.video.srcObject = stream; el.video.play && el.video.play().catch(function () {});
      setRunUI('receipt-live'); show('run');
    }).catch(function (err) { el.snap.disabled = false; cameraError(err); });
  };

  // run-screen layouts: 'receipt-live' | 'receipt-review' | 'lap'
  function setRunUI(m) {
    var lap = m === 'lap';
    el.shutter.hidden = m !== 'receipt-live';
    el.receiptActions.hidden = m !== 'receipt-review';
    el.still.hidden = m !== 'receipt-review';
    el.video.style.visibility = m === 'receipt-review' ? 'hidden' : '';
    el.receiptTag.hidden = lap;
    el.stop.hidden = !lap;
    document.querySelector('.hud').hidden = !lap;
  }

  el.shutter.onclick = function () {
    var v = el.video, vw = v.videoWidth, vh = v.videoHeight;
    if (v.readyState < 2 || !vw) return;
    var cc = el.cap; cc.width = vw; cc.height = vh;
    cc.getContext('2d').drawImage(v, 0, 0, vw, vh);
    cc.toBlob(function (blob) {
      if (!blob || S.mode !== 'receipt') return;
      S.receiptBlob = blob; S.receiptStamp = C.nyStamp(new Date());
      if (S.receiptUrl) URL.revokeObjectURL(S.receiptUrl);
      S.receiptUrl = URL.createObjectURL(blob); el.still.src = S.receiptUrl;
      vibrate(60); setRunUI('receipt-review');
    }, 'image/jpeg', CFG.receiptJpegQuality || 0.92);
  };
  el.retake.onclick = function () {
    S.receiptBlob = null;
    if (S.receiptUrl) { URL.revokeObjectURL(S.receiptUrl); S.receiptUrl = ''; }
    el.still.removeAttribute('src');
    setRunUI('receipt-live');
  };
  el.next.onclick = function () {
    if (!S.receiptBlob || !S.stream) return;
    begin(C.normalizeOrder(el.order.value), S.stream);   // same camera keeps running
  };

  function begin(order, stream) {
    if (C.validOrder(order)) remember(order);
    renderRecent();
    S.order = C.validOrder(order) ? order : ''; S.stream = stream; S.mode = 'lap'; setRunUI('lap'); S.shots = []; S.files = []; S.log = []; S.skipped = { blur: 0, dup: 0 };
    S.receiptFile = new File([S.receiptBlob], C.receiptFileName(S.receiptStamp), { type: 'image/jpeg' });
    S.filter = new C.FrameFilter(); S.running = true; S.cued15 = S.cued20 = false;
    S.stamp = C.nyStamp(new Date());
    el.video.srcObject = stream; el.video.play && el.video.play().catch(function () {});
    say(el.tag, C.lapKey(S.order, S.stamp)); say(el.count, '0'); el.cue.className = ''; say(el.cue, ''); say(el.hint, '');
    show('run'); getWake();
    S.nextAt = performance.now() + 800; schedule();
  }

  /* ---------- capture loop ---------- */
  function schedule() { if (!S.running) return; clearTimeout(S.timer); S.timer = setTimeout(tick, Math.max(0, S.nextAt - performance.now())); }
  function tick() {
    if (!S.running) return;
    var v = el.video, vw = v.videoWidth, vh = v.videoHeight;
    var done = function () { S.nextAt = Math.max(performance.now() + 200, S.nextAt + S.intervalMs); schedule(); };
    if (v.readyState < 2 || !vw) { S.nextAt = performance.now() + 200; return schedule(); }
    // 1) small grayscale copy for blur / duplicate checks
    var aw = CFG.analysisWidth, ah = Math.round(aw * vh / vw), ac = el.ana;
    ac.width = aw; ac.height = ah;
    var actx = ac.getContext('2d', { willReadFrequently: true });
    actx.drawImage(v, 0, 0, aw, ah);
    var gray = C.toGray(actx.getImageData(0, 0, aw, ah).data, aw, ah);
    var r = S.filter.evaluate(gray, aw, ah);
    S.log.push({ t: Math.round(performance.now()), reason: r.reason, score: Math.round(r.score), thr: Math.round(r.thr), ham: r.ham, mad: r.mad == null ? null : +r.mad.toFixed(1) });
    if (!r.keep) {
      S.skipped[r.reason]++; flash('skip');
      hint(r.reason === 'blur' ? 'Blurry' : 'Same view');
      return done();
    }
    // 2) full-size JPEG only for keepers
    var cc = el.cap; cc.width = vw; cc.height = vh;
    cc.getContext('2d').drawImage(v, 0, 0, vw, vh);
    cc.toBlob(function (blob) {
      if (!S.running || !blob) return done();
      S.shots.push(blob); flash('ok');
      var n = S.shots.length; say(el.count, String(n));
      if (n >= CFG.strongAt && !S.cued20) { S.cued20 = true; el.cue.className = 'stopnow'; say(el.cue, 'STOP'); vibrate([250, 100, 250, 100, 250]); beep(1200, 3); }
      else if (n >= CFG.goodAt && !S.cued15) { S.cued15 = true; el.cue.className = 'done'; say(el.cue, 'DONE ✓'); vibrate([300]); beep(880, 2); }
      if (n >= CFG.cap) return stop();
      done();
    }, 'image/jpeg', CFG.jpegQuality);
  }

  /* ---------- stop / review ---------- */
  el.stop.onclick = function () { stop(); };
  function stop() {
    if (!S.running) return;
    S.running = false; clearTimeout(S.timer);
    try { S.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    el.video.srcObject = null; dropWake();
    S.files = S.shots.map(function (b, i) { return new File([b], C.lapFileName(S.order, S.stamp, i + 1), { type: 'image/jpeg', lastModified: Date.now() }); });
    S.bundle = (S.receiptFile ? [S.receiptFile] : []).concat(S.files);   // receipt first
    S.urls.forEach(function (u) { URL.revokeObjectURL(u); }); S.urls = [];
    el.thumbs.innerHTML = '';
    S.bundle.forEach(function (f, i) {
      var u = URL.createObjectURL(f); S.urls.push(u);
      var d = document.createElement('div'); d.className = 'th';
      var im = new Image(); im.src = u; im.alt = f.name; d.appendChild(im);
      if (i === 0 && S.receiptFile) { var t = document.createElement('span'); t.textContent = 'RECEIPT'; d.appendChild(t); }
      el.thumbs.appendChild(d);
    });
    say(el.revCount, String(S.files.length)); say(el.revOrder, C.lapKey(S.order, S.stamp));
    var none = !S.bundle.length;
    el.send.hidden = none; el.zip.hidden = none;
    say(el.revMsg, !S.files.length ? 'No sharp lap shots.' : '');
    el.clear.hidden = true; el.confirm.hidden = true; S.sent = false;
    show('review');
    if (!none) {
      var auto = !!(window.WAUpload && window.WAUpload.configured()), key = C.lapKey(S.order, S.stamp);
      S.uploadKey = key; var rf = S.receiptFile;
      if (auto) say(el.revMsg, 'Uploading…');
      Promise.resolve().then(function () {
        return CFG.uploadStills(key, S.receiptFile, S.files, function (d, t) { if (S.receiptFile === rf && !S.sent) say(el.revMsg, 'Uploading ' + d + '/' + t + '…'); });
      }).then(function (ok) {
        if (S.receiptFile !== rf) return;
        if (ok === true) { markSent('Uploaded ✓'); }
        else if (auto && !S.sent) say(el.revMsg, 'Upload failed – saved to retry. Or SEND ALL.');
        refreshUpl();
      }).catch(function () {});
    }
  }

  el.again.onclick = function () { show('setup'); say(el.msg, ''); };

  el.send.onclick = function () {
    if (!S.bundle.length) return;
    var total = S.bundle.reduce(function (t, f) { return t + f.size; }, 0);
    if (S.bundle.length > CFG.shareMaxFiles || total > CFG.shareMaxBytes) { shareZipOrDownload(); return; }
    var data = { files: S.bundle, title: S.order + ' walk-around' };
    var can = false; try { can = navigator.canShare && navigator.canShare(data); } catch (e) {}
    if (can && navigator.share) {
      navigator.share(data).then(function () { markSent('Shared ✓'); }).catch(function (e) {
        if (e && e.name === 'AbortError') return;      // user closed the share sheet
        saveZip();                                      // share failed -> fall back
      });
    } else saveZip();
  };
  el.zip.onclick = function () { saveZip(); };

  function buildZip() {
    return Promise.all(S.bundle.map(function (f) { return f.arrayBuffer().then(function (b) { return { name: f.name, data: new Uint8Array(b) }; }); }))
      .then(function (entries) {
        return { blob: C.makeZip(entries, new Date()), name: C.zipFileName(S.order, S.stamp) };
      });
  }

  // Big bundle (>10 files or > ~45 MB): share ONE zip (receipt first inside). Download if zip sharing
  // isn't supported or fails. A user cancel does nothing.
  function shareZipOrDownload() {
    return buildZip().then(function (z) {
      var zipFile = new File([z.blob], z.name, { type: 'application/zip' });
      var data = { files: [zipFile], title: z.name };
      var can = false; try { can = navigator.share && navigator.canShare && navigator.canShare(data); } catch (e) {}
      if (!can) return downloadZip(z);
      return navigator.share(data).then(function () { markSent('Shared ' + z.name + ' ✓'); }).catch(function (e) {
        if (e && e.name === 'AbortError') return;
        return downloadZip(z);
      });
    });
  }

  function downloadZip(z) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(z.blob); a.download = z.name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    markSent('Saved ' + z.name);
    S.lastZip = { name: z.name, size: z.blob.size };
  }

  function saveZip() { return buildZip().then(downloadZip); }

  /* ---------- after send: offer to clear this lap (never automatic) ---------- */
  // Only frees the page's own copies in memory. Files already shared/downloaded to the
  // phone (Gallery, Downloads) are outside the browser and are not touched.
  function markSent(msg) { S.sent = true; say(el.revMsg, msg); el.clear.hidden = false; }
  el.clear.onclick = function () { if (!S.sent) return; el.confirm.hidden = false; };
  el.no.onclick = function () { el.confirm.hidden = true; };
  el.yes.onclick = function () {
    el.confirm.hidden = true;
    S.urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} }); S.urls = [];
    if (S.receiptUrl) { try { URL.revokeObjectURL(S.receiptUrl); } catch (e) {} }
    S.receiptUrl = ''; el.still.removeAttribute('src');
    if (S.uploadKey && window.WAUpload) window.WAUpload.dropQueued(S.uploadKey, S.receiptFile).then(refreshUpl);  // he confirmed it was sent
    S.uploadKey = '';
    S.receiptBlob = null; S.receiptFile = null; S.receiptStamp = ''; S.bundle = []; S.order = ''; S.mode = '';
    S.shots = []; S.files = []; S.log = []; S.stamp = ''; S.sent = false;
    el.thumbs.innerHTML = '';
    el.clear.hidden = true; say(el.revMsg, ''); say(el.revCount, '0'); say(el.revOrder, '');
    // recent orders (wa_recent) and interval pref (wa_ms) are kept
    show('setup'); say(el.msg, '');
  };

  /* offline */
  if ('serviceWorker' in navigator && window.isSecureContext && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  window.WA = { state: S, el: el, stop: stop, saveZip: saveZip };
})();
