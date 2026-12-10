/* ================= UPLOAD HOOK =================
 * Called automatically when a lap stops.
 *
 * groupKey    : "LAP-2026-12-10_1508" (temporary lap id) or the optional order # "JB-35742"
 * receiptFile : File  receipt_<YYYY-MM-DD_HHMM>.jpg  (the part activity receipt photo)
 * files       : array of File (JPEG) lap stills, <groupKey>_walk_NN.jpg
 * onProgress  : optional (done, total) callback
 * meta        : optional {lapId, items} - the lap is kept in phone storage (long laps); upload.js reads the photos from there
 * return      : true if uploaded (the page shows "Uploaded"), false otherwise
 *               (the page keeps SEND ALL / ZIP as the fallback).
 *
 * Auto-upload is OFF until a Worker URL and this phone's upload key are set. Set them ONCE on
 * the phone by opening:  https://<site>/#w=<worker-url>&k=<upload-key>
 * (saved in the phone's localStorage; never written into this public file).
 * workerUrl below can also hold the URL; the key must never go in this file.
 */
async function uploadStills(groupKey, receiptFile, files, onProgress, meta) {
  if (!window.WAUpload) return false;
  return window.WAUpload.uploadStills(groupKey, receiptFile, files, onProgress, meta);
}

/* Tunables */
window.WA_CONFIG = {
  uploadStills: uploadStills,
  workerUrl: '',      // Worker URL, e.g. https://warehouse-walkaround-upload.<acct>.workers.dev (or set once via #w=...)
  intervalMs: 1500,   // default capture spacing (1000-2000 allowed in the UI)
  goodAt: 15,         // first "done" cue
  strongAt: 20,       // second cue
  cap: 0,             // auto-stop after this many stills; 0 = no cap (lap runs until STOP). Was 25 before wa-v7.
  hardStop: 900,      // safety stop for a runaway lap (also the Worker's per-lap file limit is 1000)
  buzzEvery: 5,       // short buzz each time this many more distinct views are kept (coverage feedback)
  stallAfter: 4,      // this many skipped frames in a row -> "Keep walking" / "Slow down" nudge
  thinAt: 120,        // above this many stills, drop near-duplicates / soft frames (same thresholds as live capture)
  thinStep: 40,       // ...and again every this many new stills
  lowSpaceMB: 300,    // warn when the phone has less than this free for the page
  criticalSpaceMB: 60,// auto-stop (lap kept) below this
  maxThumbs: 40,      // review screen shows at most this many thumbnails (evenly spaced)
  zipPartBytes: 1024 * 1024 * 1024, // one ZIP up to ~1 GB; bigger laps split into _part1of2, _part2of2 (receipt first in part 1)
  jpegQuality: 0.85,
  shareMaxFiles: 10,          // SEND ALL: more files than this -> share one ZIP instead
  shareMaxBytes: 45 * 1024 * 1024, // ...or more total bytes than this (Android share cap is 50 MiB)
  receiptJpegQuality: 0.92,  // higher quality for readable receipt text
  idealWidth: 3264, idealHeight: 2448,  // ~8 MP; raise for more detail (bigger files)
  analysisWidth: 192  // px width of the small copy used for blur/duplicate checks
};
