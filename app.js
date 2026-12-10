/* Walk-around camera - UI + capture loop. Needs config.js and core.js loaded first. */
(function () {
  'use strict';
  var C = window.WACore, CFG = window.WA_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var el = {
    setup: $('setup'), run: $('run'), review: $('review'), order: $('order'), recent: $('recent'), msg: $('msg'),
    start: $('start'), video: $('video'), flash: $('flash'), tag: $('order-tag'), count: $('count'), cue: $('cue'),
    hint: $('hint'), stop: $('stop'), revCount: $('rev-count'), revOrder: $('rev-order'), thumbs: $('thumbs'),
    revMsg: $('rev-msg'), send: $('send'), zip: $('zip'), again: $('again'), clear: $('clear'), confirm: $('confirm'), yes: $('yes'), no: $('no'), cap: $('cap'), ana: $('ana')
  };

  var S = { running: false, order: '', stamp: '', shots: [], files: [], filter: null, stream: null, timer: null,
            intervalMs: CFG.intervalMs, wakeLock: null, audio: null, skipped: { blur: 0, dup: 0 }, log: [], urls: [] };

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

  /* ---------- start ---------- */
  el.start.onclick = function () {
    var o = C.normalizeOrder(el.order.value); el.order.value = o;
    if (!C.validOrder(o)) { say(el.msg, 'Type it like JB-35742'); vibrate(80); el.order.focus(); return; }
    if (!secureOk) { say(el.msg, 'Camera needs a secure (https) link.'); return; }
    try { var AC = window.AudioContext || window.webkitAudioContext; if (AC) { S.audio = S.audio || new AC(); S.audio.resume(); } } catch (e) {}
    say(el.msg, 'Starting camera…'); el.start.disabled = true;
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: CFG.idealWidth }, height: { ideal: CFG.idealHeight } },
      audio: false
    }).then(function (stream) {
      el.start.disabled = false; say(el.msg, '');
      begin(o, stream);
    }).catch(function (err) {
      el.start.disabled = false;
      var n = err && err.name;
      say(el.msg, n === 'NotAllowedError' || n === 'SecurityError' ? 'Camera blocked. Tap the lock icon → Allow camera.' :
                  n === 'NotFoundError' || n === 'OverconstrainedError' ? 'No camera found.' :
                  n === 'NotReadableError' ? 'Camera busy. Close other apps.' : 'Camera error: ' + (n || 'unknown'));
    });
  };

  function begin(order, stream) {
    remember(order); renderRecent();
    S.order = order; S.stream = stream; S.shots = []; S.files = []; S.log = []; S.skipped = { blur: 0, dup: 0 };
    S.filter = new C.FrameFilter(); S.running = true; S.cued15 = S.cued20 = false;
    S.stamp = C.nyStamp(new Date());
    el.video.srcObject = stream; el.video.play && el.video.play().catch(function () {});
    say(el.tag, order); say(el.count, '0'); el.cue.className = ''; say(el.cue, ''); say(el.hint, '');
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
    S.files = S.shots.map(function (b, i) { return new File([b], C.fileName(S.order, S.stamp, i + 1), { type: 'image/jpeg', lastModified: Date.now() }); });
    S.urls.forEach(function (u) { URL.revokeObjectURL(u); }); S.urls = [];
    el.thumbs.innerHTML = '';
    S.files.forEach(function (f) { var u = URL.createObjectURL(f); S.urls.push(u); var im = new Image(); im.src = u; im.alt = f.name; el.thumbs.appendChild(im); });
    say(el.revCount, String(S.files.length)); say(el.revOrder, S.order);
    var none = !S.files.length;
    el.send.hidden = none; el.zip.hidden = none;
    say(el.revMsg, none ? 'No sharp shots. Try again.' : '');
    el.clear.hidden = true; el.confirm.hidden = true; S.sent = false;
    show('review');
    if (!none) {
      Promise.resolve().then(function () { return CFG.uploadStills(S.order, S.files); })
        .then(function (ok) { if (ok === true) say(el.revMsg, 'Sent ✓'); }).catch(function () {});
    }
  }

  el.again.onclick = function () { show('setup'); say(el.msg, ''); };

  el.send.onclick = function () {
    if (!S.files.length) return;
    var data = { files: S.files, title: S.order + ' walk-around' };
    var can = false; try { can = navigator.canShare && navigator.canShare(data); } catch (e) {}
    if (can && navigator.share) {
      navigator.share(data).then(function () { markSent('Shared ✓'); }).catch(function (e) {
        if (e && e.name === 'AbortError') return;      // user closed the share sheet
        saveZip();                                      // share failed -> fall back
      });
    } else saveZip();
  };
  el.zip.onclick = function () { saveZip(); };

  function saveZip() {
    return Promise.all(S.files.map(function (f) { return f.arrayBuffer().then(function (b) { return { name: f.name, data: new Uint8Array(b) }; }); }))
      .then(function (entries) {
        var blob = C.makeZip(entries, new Date()), name = S.order + '_' + S.stamp + '_walk.zip';
        var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
        markSent('Saved ' + name);
        S.lastZip = { name: name, size: blob.size };
      });
  }

  /* ---------- after send: offer to clear this lap (never automatic) ---------- */
  // Only frees the page's own copies in memory. Files already shared/downloaded to the
  // phone (Gallery, Downloads) are outside the browser and are not touched.
  function markSent(msg) { S.sent = true; say(el.revMsg, msg); el.clear.hidden = false; }
  el.clear.onclick = function () { if (!S.sent) return; el.confirm.hidden = false; };
  el.no.onclick = function () { el.confirm.hidden = true; };
  el.yes.onclick = function () {
    el.confirm.hidden = true;
    S.urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} }); S.urls = [];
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
