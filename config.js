/* ================= UPLOAD HOOK (edit here later) =================
 * Called automatically when a lap stops. Today it does nothing and returns
 * false -> the page just shows the Send all / ZIP buttons. NO service is connected.
 *
 * groupKey    : "LAP-2026-12-10_1508" (temporary lap id) or the optional order # "JB-35742"
 * receiptFile : File  receipt_<YYYY-MM-DD_HHMM>.jpg  (the activity-report receipt photo)
 * files       : array of File (JPEG) lap stills, <groupKey>_walk_NN.jpg
 * return      : true if uploaded (the page then shows "Sent"), false otherwise.
 *
 * Example (commented out) - multipart POST to your own endpoint:
 *
 *   async function uploadStills(groupKey, receiptFile, files) {
 *     const fd = new FormData();
 *     fd.append('group', groupKey);
 *     if (receiptFile) fd.append('receipt', receiptFile, receiptFile.name);
 *     files.forEach(f => fd.append('files', f, f.name));
 *     const r = await fetch('https://YOUR-ENDPOINT.example/upload', { method: 'POST', body: fd });
 *     return r.ok;
 *   }
 */
async function uploadStills(groupKey, receiptFile, files) {
  return false; // not connected
}

/* Tunables */
window.WA_CONFIG = {
  uploadStills: uploadStills,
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
