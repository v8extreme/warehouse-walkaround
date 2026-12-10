# Warehouse walk-around camera

Phone-only page (Samsung Galaxy, Chrome). Type/pick the order (e.g. JB-35742), tap START, walk a lap, tap STOP, tap SEND ALL.

## Publish these files (site root = repo root; all paths are relative)
index.html, styles.css, app.js, core.js, config.js, manifest.webmanifest, sw.js, icon-192.png, icon-512.png, .nojekyll

## Test-only (do not publish; listed in .gitignore)
tests/ (unit.js, e2e.js, make_fake_video.py), screenshots-test/

## Upload later
Edit uploadStills(order, files) in config.js. It currently returns false (nothing is sent).
Bump VERSION in sw.js whenever any published file changes (offline cache).
Suggested repo name: warehouse-walkaround
