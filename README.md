# Warehouse walk-around camera

Phone-only page (Samsung Galaxy, Chrome).

1. Tap **SNAP RECEIPT** (the Part Activity Receipt). The rear camera opens; tap the round shutter once. Check the photo: **RETAKE** or **NEXT**.
   Optional: open "optional: order #" and type/pick an order (e.g. JB-35742). Nothing requires it.
2. **NEXT** starts the pallet lap (4 sides + top). Stills are auto-captured; blurry and duplicate frames are dropped. Cues at 15 ("DONE") and 20 ("STOP"); auto-stop at 25. Tap STOP to finish.
3. Review: **SEND ALL** shares the receipt photo first, then all lap stills. **ZIP** downloads them as one zip (receipt first). After sending, **SENT? CLEAR THIS LAP** -> YES clears the page's copies of the receipt and stills (not the phone's Gallery/Downloads).

## File names (America/New_York time)
- Receipt: `receipt_<YYYY-MM-DD_HHMM>.jpg` (time the receipt was snapped)
- Lap stills: `LAP-<YYYY-MM-DD_HHMM>_walk_<nn>.jpg` (lap start), or `<ORDER>_walk_<nn>.jpg` if an optional order # was entered
- ZIP: `LAP-<YYYY-MM-DD_HHMM>.zip` or `<ORDER>.zip`

## Publish these files (site root = repo root; all paths are relative)
index.html, styles.css, app.js, core.js, config.js, manifest.webmanifest, sw.js, icon.svg, .nojekyll

## Test-only (do not publish; listed in .gitignore)
tests/, screenshots-test/

## Upload later
Edit `uploadStills(groupKey, receiptFile, files)` in config.js. It currently returns false (nothing is sent).
Bump VERSION in sw.js whenever any published file changes (offline cache).
