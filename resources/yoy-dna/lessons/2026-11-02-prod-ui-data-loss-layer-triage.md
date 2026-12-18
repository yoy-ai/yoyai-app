# [debugging] "My data is gone" — check the storage layer before announcing data loss

## Task
A user says their data has disappeared: a history list, records or an entry vanished from the app UI. You are about to declare data loss or propose a restore.

## Solution
- **The UI not showing something is not the data being gone.** First check the storage layer directly (the database file, the JSON, the raw store) and confirm the records still exist.
- **If the data is there, the problem narrows to the display layer**: pin down which file save writes to and which file load reads from. Two different paths is the most common cause.
- **Check for similarly named files** (`example.js` next to `example-dom.js`): duplicate files shadowing each other are a breeding ground for display bugs.
- **Correct code on disk with a still-wrong UI means the running instance holds an old version** — reload or restart before testing again.
- **Report the layers separately**: "the data layer is intact ✓, the display layer is reading the wrong path" — never a blanket "your data is gone" that frightens the user for no reason.
