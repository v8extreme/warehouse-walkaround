# Warehouse walk-around camera

Phone-only page (Samsung Galaxy, Chrome).

1. Tap **SNAP RECEIPT** (the Part Activity Receipt). The rear camera opens; tap the round shutter once. Check the photo: **RETAKE** or **NEXT**.
   Optional: open "optional: order #" and type/pick an order (e.g. JB-35742). Nothing requires it.
2. **NEXT** starts the pallet lap (4 sides + top). Stills are auto-captured; blurry and duplicate frames are dropped. No photo limit: the lap runs until you tap STOP. Photos are saved on the phone as they are taken (not held in memory). Cues at 15 ("DONE") and 20 ("STOP"), a short buzz every 5 new views, and a "Keep walking" / "Slow down" nudge if the view stops changing. On very long laps, near-duplicate and soft frames are cleaned up automatically. If the phone is running low on space the page says so, and stops the lap safely before it runs out.
   If the page reloads or crashes mid-lap, the start screen shows **RESUME LAP** (keeps going where it left off), **FINISH & SEND** (closes it without the camera) or **DISCARD**. A stopped lap that was not sent shows **OPEN LAP**.
3. Review: **SEND ALL** shares the receipt photo first, then all lap stills. **ZIP** downloads them as one zip (receipt first; a huge lap is split into _part1of2, _part2of2 ... with the receipt in part 1). With auto-upload set up, laps upload by themselves and SEND ALL / ZIP remain as the backup. After sending, **SENT? CLEAR THIS LAP** -> YES clears the page's copies of the receipt and stills (not the phone's Gallery/Downloads).

## File names (America/New_York time)
- Receipt: `receipt_<YYYY-MM-DD_HHMM>.jpg` (time the receipt was snapped)
- Lap stills: `LAP-<YYYY-MM-DD_HHMM>_walk_<nn>.jpg` (lap start), or `<ORDER>_walk_<nn>.jpg` if an optional order # was entered
- ZIP: `LAP-<YYYY-MM-DD_HHMM>.zip` or `<ORDER>.zip`

## Publish these files (site root = repo root; all paths are relative)
index.html, styles.css, app.js, core.js, store.js, upload.js, config.js, manifest.webmanifest, sw.js, icon.svg, .nojekyll

## Test-only (do not publish; listed in .gitignore)
tests/, screenshots-test/

## Upload
`uploadStills(...)` in config.js hands the lap to upload.js, which sends it to the Cloudflare Worker once the phone has been set up (one-time link with `#w=<worker>&k=<phone key>`; the key is stored on the phone only, never in these files).
Bump VERSION in sw.js whenever any published file changes (offline cache).
