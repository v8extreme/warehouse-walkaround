/* ================= UPLOAD HOOK =================
 * Called automatically when a lap stops.
 *
 * groupKey    : "LAP-2026-12-10_1508" (temporary lap id) or the optional order # "JB-35742"
 * receiptFile : File  receipt_<YYYY-MM-DD_HHMM>.jpg  (the part activity receipt photo)
 * files       : array of File (JPEG) lap stills, <groupKey>_walk_NN.jpg
 * onProgress  : optional (done, total) callback
 * return      : true if uploaded (the page shows "Uploaded"), false otherwise
 *               (the page keeps SEND ALL / ZIP as the fallback).
 *
 * Auto-upload is OFF until a Worker URL and this phone's upload key are set. Set them ONCE on
 * the phone by opening:  https://<site>/#w=<worker-url>&k=<upload-key>
 * (saved in the phone's localStorage; never written into this public file).
 * workerUrl below can also hold the URL; the key must never go in this file.
 */
async function uploadStills(groupKey, receiptFile, files, onProgress) {
  if (!window.WAUpload) return false;
  return window.WAUpload.uploadStills(groupKey, receiptFile, files, onProgress);
}

/* Tunables */
window.WA_CONFIG = {
  uploadStills: uploadStills,
  workerUrl: '',      // Worker URL, e.g. https://warehouse-walkaround-upload.<acct>.workers.dev (or set once via #w=...)
  intervalMs: 1500,   // default capture spacing (1000-2000 allowed in the UI)
  goodAt: 15,         // first "done" cue
  strongAt: 20,       // second cue
  cap: 25,            // auto-stop
  jpegQuality: 0.85,
  shareMaxFiles: 10,          // SEND ALL: more files than this -> share one ZIP instead
  shareMaxBytes: 45 * 1024 * 1024, // ...or more total bytes than this (Android share cap is 50 MiB)
  receiptJpegQuality: 0.92,  // higher quality for readable receipt text
  idealWidth: 3264, idealHeight: 2448,  // ~8 MP; raise for more detail (bigger files)
  analysisWidth: 192  // px width of the small copy used for blur/duplicate checks
};
