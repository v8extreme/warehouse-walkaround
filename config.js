/* ================= UPLOAD HOOK (edit here later) =================
 * Called automatically when a lap stops (and again if you tap "Send all").
 * Today it does nothing and returns false -> the page just shows the
 * Send all / ZIP buttons. NO service is connected.
 *
 * order : "JB-35742"
 * files : array of File objects (JPEG), already named ORDER_YYYY-MM-DD_HHMM_walk_NN.jpg
 * return: true if uploaded (the page then shows "Sent"), false otherwise.
 *
 * Example (commented out) - multipart POST to your own endpoint:
 *
 *   async function uploadStills(order, files) {
 *     const fd = new FormData();
 *     fd.append('order', order);
 *     files.forEach(f => fd.append('files', f, f.name));
 *     const r = await fetch('https://YOUR-ENDPOINT.example/upload', { method: 'POST', body: fd });
 *     return r.ok;
 *   }
 */
async function uploadStills(order, files) {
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
  idealWidth: 3264, idealHeight: 2448,  // ~8 MP; raise for more detail (bigger files)
  analysisWidth: 192  // px width of the small copy used for blur/duplicate checks
};
