/* Walk-around camera - UI + capture loop. Needs config.js and core.js loaded first. */
(function () {
  'use strict';
  var C = window.WACore, CFG = window.WA_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var el = {
    setup: $('setup'), run: $('run'), review: $('review'), order: $('order'), recent: $('recent'), msg: $('msg'),
    snap: $('snap'), still: $('still'), receiptTag: $('receipt-tag'), sides: $('sides'), shutter: $('shutter'), receiptActions: $('receipt-actions'), retake: $('retake'), next: $('next'), video: $('video'), flash: $('flash'), tag: $('order-tag'), count: $('count'), cue: $('cue'),
    hint: $('hint'), stop: $('stop'), revCount: $('rev-count'), revOrder: $('rev-order'), thumbs: $('thumbs'),
    revMsg: $('rev-msg'), space: $('space'), warn: $('warn'), covbar: $('covbar'), resume: $('resume'), resumeMsg: $('resume-msg'), resumeGo: $('resume-go'), resumeFinish: $('resume-finish'), resumeDrop: $('resume-drop'), dconfirm: $('dconfirm'), dyes: $('dyes'), dno: $('dno'), send: $('send'), zip: $('zip'), again: $('again'), clear: $('clear'), confirm: $('confirm'), yes: $('yes'), no: $('no'), cap: $('cap'), ana: $('ana')
  };

  var S = { running: false, order: '', stamp: '', shots: [], files: [], filter: null, stream: null, timer: null,
            intervalMs: CFG.intervalMs, wakeLock: null, audio: null, skipped: { blur: 0, dup: 0 }, log: [], urls: [], mode: '', receiptBlob: null, receiptStamp: '', receiptFile: null, receiptUrl: '', bundle: [],
            lapId: '', lap: null, seq: 0, kept: 0, streak: 0, thinned: 0, lastThin: 0, items: [], space: null, persisted: null, pending: null };
  var Store = window.WAStore;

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
    // the lap lives in phone storage (IndexedDB), not in memory: no photo cap, and it survives a reload / crash
    S.lapId = 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    S.seq = 0; S.kept = 0; S.streak = 0; S.thinned = 0; S.lastThin = 0; S.items = [];
    S.lap = { id: S.lapId, state: 'recording', order: S.order, stamp: S.stamp, receipt: S.receiptBlob, receiptName: S.receiptFile.name, receiptStamp: S.receiptStamp,
              intervalMs: S.intervalMs, startedAt: Date.now() };
    S.writes = Store.purgeSent(S.lapId).catch(function () {}).then(function () { return Store.putLap(S.lap); }).catch(function () {});
    Store.persist().then(function (p) { S.persisted = p; });
    checkSpace();
    el.video.srcObject = stream; el.video.play && el.video.play().catch(function () {});
    say(el.tag, C.lapKey(S.order, S.stamp)); say(el.count, '0'); el.cue.className = ''; say(el.cue, ''); say(el.hint, ''); setCov(0);
    show('run'); getWake();
    S.nextAt = performance.now() + 800; schedule();
  }

  /* ---------- phone storage ---------- */
  function showSpace(lv) {
    var low = !!lv && lv.level !== 'ok';
    el.space.hidden = !low || S.running; say(el.space, low ? lv.msg : '');
    el.warn.hidden = !(low && S.running); say(el.warn, low ? lv.msg : '');
  }
  function checkSpace() {
    return Store.estimate().then(function (e) { var lv = C.storageLevel(e, { lowMB: CFG.lowSpaceMB, critMB: CFG.criticalSpaceMB }); S.space = lv; showSpace(lv); return lv; }).catch(function () { return null; });
  }
  function setCov(n) { var f = Math.min(1, n / CFG.goodAt); el.covbar.style.width = Math.round(f * 100) + '%'; el.covbar.className = n >= CFG.goodAt ? 'full' : ''; }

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
    if (S.log.length > 300) S.log.splice(0, S.log.length - 300);
    if (!r.keep) {
      S.skipped[r.reason]++; flash('skip'); S.streak++;
      hint(r.reason === 'blur' ? 'Blurry' : 'Same view');
      if (S.streak >= CFG.stallAfter && S.streak % CFG.stallAfter === 0) {          // not getting new views: nudge
        vibrate([80, 60, 80]); say(el.hint, r.reason === 'blur' ? 'Slow down' : 'Keep walking'); clearTimeout(hintT); hintT = setTimeout(function () { say(el.hint, ''); }, 2200);
      }
      return done();
    }
    S.streak = 0;
    // 2) full-size JPEG only for keepers; it goes straight to phone storage
    var cc = el.cap; cc.width = vw; cc.height = vh;
    cc.getContext('2d').drawImage(v, 0, 0, vw, vh);
    cc.toBlob(function (blob) {
      if (!S.running || !blob) return done();
      var n = ++S.seq;
      Store.addShot(S.lapId, n, blob, { score: r.score, hash: r.hash, tiny: r.tiny }).then(function () {
        if (!S.running) return;   // stopped while writing: finishLap lists what is stored
        S.shots.push({ n: n, size: blob.size }); S.kept++; flash('ok');
        onKept().then(function (stopped) { if (!stopped) done(); });
      }, function (err) { storageFull(err); });
    }, 'image/jpeg', CFG.jpegQuality);
  }

  // after a stored shot: counter, cues, coverage buzz, thinning, storage check. Resolves true if it stopped the lap.
  function onKept() {
    var n = S.shots.length; say(el.count, String(n)); setCov(n);
    if (n >= CFG.strongAt && !S.cued20) { S.cued20 = true; el.cue.className = 'stopnow'; say(el.cue, 'STOP'); vibrate([250, 100, 250, 100, 250]); beep(1200, 3); }
    else if (n >= CFG.goodAt && !S.cued15) { S.cued15 = true; el.cue.className = 'done'; say(el.cue, 'DONE ✓'); vibrate([300]); beep(880, 2); }
    else if (CFG.buzzEvery && S.kept % CFG.buzzEvery === 0) vibrate(40);          // coverage buzz: another few new views
    if ((CFG.cap && n >= CFG.cap) || S.kept >= CFG.hardStop) { stop(); return Promise.resolve(true); }
    var chain = maybeThin();
    if (S.kept % 10 === 0 || (S.space && S.space.level !== 'ok')) chain = chain.then(checkSpace).then(function (lv) {
      if (lv && lv.level === 'critical') { stop(lv.msg); return true; }
      if (lv && lv.level === 'low') return thin(1.6).then(function () { return false; });
      return false;
    });
    return chain.then(function (x) { return x === true; }, function () { return false; });
  }

  function storageFull(err) {
    if (!S.running) return;
    var q = err && /quota|full/i.test((err.name || '') + ' ' + (err.message || ''));
    stop(q ? 'Phone storage is full. Your photos so far are saved.' : 'Could not save a photo. Your photos so far are saved.');
  }

  /* ---------- thinning (near-duplicates + soft frames, same thresholds as live capture) ---------- */
  function thin(loosen) {
    return Store.listSigs(S.lapId).then(function (sigs) {
      var res = C.thinShots(sigs.filter(function (g) { return g.hash && g.tiny; }), { loosen: loosen, minKeep: CFG.goodAt });
      var ns = res.drop.map(function (d) { return d.n; });
      S.lastThin = S.shots.length - ns.length;
      if (!ns.length) return 0;
      return Store.deleteShots(S.lapId, ns).then(function () {
        var gone = {}; ns.forEach(function (x) { gone[x] = 1; });
        S.shots = S.shots.filter(function (x) { return !gone[x.n]; });
        S.thinned += ns.length; S.lastThin = S.shots.length;
        say(el.count, String(S.shots.length));
        if (S.running) hint('Cleaned up ' + ns.length + ' similar');
        return ns.length;
      });
    });
  }
  function maybeThin() {
    var n = S.shots.length;
    if (n < CFG.thinAt || n - S.lastThin < CFG.thinStep) return Promise.resolve(0);
    return thin(n >= CFG.thinAt * 2 ? 1.4 : 1);
  }

  /* ---------- stop / review ---------- */
  el.stop.onclick = function () { stop(); };
  function stop(note) {
    if (!S.running) return Promise.resolve();
    S.running = false; clearTimeout(S.timer);
    try { S.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    el.video.srcObject = null; dropWake();
    el.stop.disabled = true; say(el.hint, 'Saving…');
    return finishLap(typeof note === 'string' ? note : '');
  }

  // Close the lap in phone storage, then show the review screen. Also used by "FINISH & SEND" after a crash.
  function finishLap(note) {
    return S.writes.then(function () { return S.shots.length > CFG.thinAt ? thin(1) : 0; })
      .then(function () { return Store.listSigs(S.lapId); })
      .then(function (sigs) {
        var w = C.nameWidth(sigs.length);
        S.items = sigs.map(function (g, i) { return { n: g.n, name: C.lapFileName(S.order, S.stamp, i + 1, w), size: g.size }; });
        S.lap.state = 'review'; S.lap.items = S.items; S.lap.stoppedAt = Date.now(); S.lap.skipped = S.skipped; S.lap.thinned = S.thinned; S.lap.note = note || '';
        return Store.putLap(S.lap).catch(function () {});
      })
      .then(function () { return loadFiles(); })
      .then(function () { renderReview(note); startUpload(); })
      .then(function () { el.stop.disabled = false; refreshResume(); }, function () { el.stop.disabled = false; });
  }

  // Photos come back from phone storage as disk-backed Files (a few at a time), never all decoded in memory.
  function loadFiles() {
    S.files = []; var i = 0, items = S.items;
    function batch() {
      if (i >= items.length) return Promise.resolve();
      var part = items.slice(i, i + 20); i += 20;
      return Promise.all(part.map(function (it) { return Store.getShot(S.lapId, it.n); })).then(function (blobs) {
        blobs.forEach(function (b, k) { if (b) S.files.push(new File([b], part[k].name, { type: 'image/jpeg', lastModified: Date.now() })); });
        return batch();
      });
    }
    return batch();
  }

  function renderReview(note) {
    S.bundle = (S.receiptFile ? [S.receiptFile] : []).concat(S.files);   // receipt first
    S.urls.forEach(function (u) { URL.revokeObjectURL(u); }); S.urls = [];
    el.thumbs.innerHTML = '';
    // short laps show every photo; long laps show an evenly spaced sample (receipt always first)
    var max = CFG.maxThumbs, idx = [];
    if (S.bundle.length <= max) S.bundle.forEach(function (f, i) { idx.push(i); });
    else { idx.push(0); var rest = S.bundle.length - 1, want = max - 1; for (var k = 0; k < want; k++) idx.push(1 + Math.floor(k * rest / want)); }
    idx.forEach(function (i) {
      var f = S.bundle[i], u = URL.createObjectURL(f); S.urls.push(u);
      var d = document.createElement('div'); d.className = 'th';
      var im = new Image(); im.decoding = 'async'; im.src = u; im.alt = f.name; d.appendChild(im);
      if (i === 0 && S.receiptFile) { var t = document.createElement('span'); t.textContent = 'RECEIPT'; d.appendChild(t); }
      el.thumbs.appendChild(d);
    });
    if (idx.length < S.bundle.length) { var more = document.createElement('div'); more.className = 'more'; more.textContent = '+' + (S.bundle.length - idx.length) + ' more'; el.thumbs.appendChild(more); }
    say(el.revCount, String(S.files.length)); say(el.revOrder, C.lapKey(S.order, S.stamp));
    var none = !S.bundle.length;
    el.send.hidden = none; el.zip.hidden = none;
    var extra = S.thinned ? S.thinned + ' similar photos cleaned up. ' : '';
    say(el.revMsg, (!S.files.length ? 'No sharp lap shots.' : '') || ((note ? note + ' ' : '') + extra).trim());
    el.clear.hidden = true; el.confirm.hidden = true; S.sent = false;
    show('review');
  }

  function startUpload() {
    if (!S.bundle.length) return;
    var auto = !!(window.WAUpload && window.WAUpload.configured()), key = C.lapKey(S.order, S.stamp);
    S.uploadKey = key; var rf = S.receiptFile;
    if (!auto) return;
    var keep = el.revMsg.textContent;
    say(el.revMsg, 'Uploading…');
    Promise.resolve().then(function () {
      return CFG.uploadStills(key, S.receiptFile, S.files, function (d, t) { if (S.receiptFile === rf && !S.sent) say(el.revMsg, 'Uploading ' + d + '/' + t + '…'); }, { lapId: S.lapId, items: S.items });
    }).then(function (ok) {
      if (S.receiptFile !== rf) return;
      if (ok === true) { markSent('Uploaded ✓'); }
      else if (!S.sent) say(el.revMsg, 'Upload failed – saved to retry. Or SEND ALL.');
      refreshUpl();
    }).catch(function () {});
  }

  /* ---------- start screen: resume / open an unfinished lap ---------- */
  function refreshResume() {
    Store.listLaps().then(function (laps) {
      var open = laps.filter(function (l) { return (l.state === 'recording' && !(S.running && l.id === S.lapId)) || l.state === 'review'; })
        .sort(function (a, b) { return b.startedAt - a.startedAt; })[0];
      if (!open) { S.pending = null; el.resume.hidden = true; return; }
      return Store.listSigs(open.id).then(function (sigs) {
        S.pending = open;
        var n = open.state === 'review' && open.items ? open.items.length : sigs.length, key = C.lapKey(open.order, open.stamp), rec = open.state === 'recording';
        say(el.resumeMsg, rec ? 'Lap ' + key + ' was interrupted. ' + n + ' photo' + (n === 1 ? '' : 's') + ' saved.' : 'Lap ' + key + ' (' + n + ' photo' + (n === 1 ? '' : 's') + ') is not sent yet.');
        el.resumeGo.textContent = rec ? 'RESUME LAP' : 'OPEN LAP';
        el.resumeFinish.hidden = !rec; el.resume.hidden = false;
      });
    }).catch(function () {});
  }

  // put the page back into the state it had for lap `l` (from phone storage)
  function restore(l, sigs) {
    S.lap = l; S.lapId = l.id; S.order = l.order || ''; S.stamp = l.stamp;
    S.receiptBlob = l.receipt; S.receiptStamp = l.receiptStamp; S.receiptFile = new File([l.receipt], l.receiptName, { type: 'image/jpeg' });
    if (l.intervalMs) S.intervalMs = l.intervalMs;
    S.skipped = l.skipped || { blur: 0, dup: 0 }; S.thinned = l.thinned || 0; S.log = [];
    S.shots = sigs.map(function (g) { return { n: g.n, size: g.size }; });
    S.seq = sigs.length ? sigs[sigs.length - 1].n : 0; S.kept = sigs.length; S.streak = 0; S.lastThin = sigs.length;
    S.items = l.items || [];
    S.filter = new C.FrameFilter();
    S.filter.resume(sigs.length ? sigs[sigs.length - 1] : null, sigs.slice(-14).map(function (g) { return g.score; }));
    S.cued15 = sigs.length >= CFG.goodAt; S.cued20 = sigs.length >= CFG.strongAt;
    S.writes = Promise.resolve();
  }

  el.resumeGo.onclick = function () {
    var l = S.pending; if (!l) return;
    if (l.state === 'review') {                      // stopped but never sent: just open it
      restore(l, []); S.items = l.items || [];
      loadFiles().then(function () { renderReview('Not sent yet.'); startUpload(); });
      return;
    }
    if (!secureOk) { say(el.msg, 'Camera needs a secure (https) link.'); return; }
    unlockAudio(); say(el.msg, 'Starting camera…'); el.resumeGo.disabled = true;
    Promise.all([openCamera(), Store.listSigs(l.id)]).then(function (a) {
      var stream = a[0], sigs = a[1];
      el.resumeGo.disabled = false; say(el.msg, '');
      restore(l, sigs);
      S.stream = stream; S.mode = 'lap'; S.running = true; setRunUI('lap');
      el.video.srcObject = stream; el.video.play && el.video.play().catch(function () {});
      say(el.tag, C.lapKey(S.order, S.stamp)); say(el.count, String(S.shots.length)); setCov(S.shots.length);
      el.cue.className = S.cued20 ? 'stopnow' : S.cued15 ? 'done' : ''; say(el.cue, S.cued20 ? 'STOP' : S.cued15 ? 'DONE ✓' : '');
      say(el.hint, 'Lap resumed'); el.resume.hidden = true; el.stop.disabled = false;
      Store.persist().then(function (p) { S.persisted = p; }); checkSpace();
      show('run'); getWake();
      S.nextAt = performance.now() + 800; schedule();
    }).catch(function (err) { el.resumeGo.disabled = false; cameraError(err); });
  };
  el.resumeFinish.onclick = function () {            // crash recovery without the camera: close it and send what was saved
    var l = S.pending; if (!l || l.state !== 'recording') return;
    Store.listSigs(l.id).then(function (sigs) { restore(l, sigs); S.running = false; return finishLap('Finished after interruption.'); });
  };
  el.resumeDrop.onclick = function () { if (S.pending) el.dconfirm.hidden = false; };
  el.dno.onclick = function () { el.dconfirm.hidden = true; };
  el.dyes.onclick = function () {
    el.dconfirm.hidden = true; var l = S.pending; if (!l) return;
    if (window.WAUpload) window.WAUpload.dropQueuedLap(l.id);
    Store.deleteLap(l.id).then(refreshResume);
  };

  el.again.onclick = function () { show('setup'); say(el.msg, ''); refreshResume(); showSpace(S.space); };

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

  // ZIP(s) of the bundle, receipt first. Photos are read one at a time (for the CRC); the zip itself points at the
  // disk-backed files, so a 300+ photo lap doesn't fill memory. A lap over zipPartBytes is split into _part1of2 ... (receipt in part 1).
  function buildZips() {
    var base = C.lapKey(S.order, S.stamp), when = new Date();
    var plan = C.planZipParts(S.bundle.map(function (f) { return f.size; }), CFG.zipPartBytes), done = 0, total = S.bundle.length;
    return plan.reduce(function (p, idxs, k) {
      return p.then(function (out) {
        var entries = idxs.map(function (i) { return { name: S.bundle[i].name, blob: S.bundle[i] }; });
        return C.makeZipBlobs(entries, when, function () { done++; if (total > 30 && done % 10 === 0 && !S.sent) say(el.revMsg, 'Making ZIP ' + done + '/' + total + '…'); })
          .then(function (blob) { out.push({ blob: blob, name: C.zipPartName(base, k + 1, plan.length) }); return out; });
      });
    }, Promise.resolve([]));
  }
  function buildZip() { return buildZips().then(function (z) { return z[0]; }); }

  // Big bundle (>10 files or > ~45 MB): share ONE zip (receipt first inside). Download if zip sharing
  // isn't supported or fails. A user cancel does nothing.
  function shareZipOrDownload() {
    return buildZips().then(function (zips) {
      var files = zips.map(function (z) { return new File([z.blob], z.name, { type: 'application/zip' }); });
      var label = zips.length > 1 ? zips.length + ' ZIPs' : zips[0].name;
      var data = { files: files, title: zips[0].name };
      var can = false; try { can = navigator.share && navigator.canShare && navigator.canShare(data); } catch (e) {}
      if (!can) return downloadZips(zips);
      return navigator.share(data).then(function () { markSent('Shared ' + label + ' ✓'); }).catch(function (e) {
        if (e && e.name === 'AbortError') return;
        return downloadZips(zips);
      });
    });
  }
  function downloadZips(zips) {
    return zips.reduce(function (p, z, i) { return p.then(function () { var last = i === zips.length - 1; downloadZip(z, last); return last ? null : new Promise(function (r) { setTimeout(r, 700); }); }); }, Promise.resolve());
  }

  function downloadZip(z, last) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(z.blob); a.download = z.name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    if (last !== false) markSent('Saved ' + z.name);
    S.lastZip = { name: z.name, size: z.blob.size };
  }

  function saveZip() { return buildZips().then(downloadZips); }

  /* ---------- after send: offer to clear this lap (never automatic) ---------- */
  // Only frees the page's own copies in memory. Files already shared/downloaded to the
  // phone (Gallery, Downloads) are outside the browser and are not touched.
  function markSent(msg) { S.sent = true; say(el.revMsg, msg); el.clear.hidden = false; if (S.lapId) Store.markSent(S.lapId).catch(function () {}); }
  el.clear.onclick = function () { if (!S.sent) return; el.confirm.hidden = false; };
  el.no.onclick = function () { el.confirm.hidden = true; };
  el.yes.onclick = function () {
    el.confirm.hidden = true;
    S.urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} }); S.urls = [];
    if (S.receiptUrl) { try { URL.revokeObjectURL(S.receiptUrl); } catch (e) {} }
    S.receiptUrl = ''; el.still.removeAttribute('src');
    if (S.uploadKey && window.WAUpload) window.WAUpload.dropQueued(S.uploadKey, S.receiptFile).then(refreshUpl);  // he confirmed it was sent
    if (S.lapId) { if (window.WAUpload) window.WAUpload.dropQueuedLap(S.lapId).then(refreshUpl); Store.deleteLap(S.lapId).then(refreshResume); }   // free the lap's phone storage
    S.lapId = ''; S.lap = null; S.items = []; S.seq = 0; S.kept = 0; S.thinned = 0;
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

  /* start-up: forget laps that were already sent, then offer any unfinished lap and warn about low phone storage */
  Store.purgeSent('').catch(function () {}).then(refreshResume);
  checkSpace();
  if (window.WAUpload) { window.WAUpload.onFlushed = function () { refreshUpl(); refreshResume(); }; }

  window.WA = { state: S, el: el, stop: stop, saveZip: saveZip, finishLap: finishLap, refreshResume: refreshResume, thin: thin, checkSpace: checkSpace };
})();
