# [documents] A generated document can be structurally empty — verify the structure, not the file size

## Task
Produce a file with a converter or generator (pptx / docx / PDF). The save succeeds and the size looks normal, but the content silently collapses: N slides become one, sections or bullets vanish without an error.

## Solution
- **A file existing is not the content being complete.** After generating or converting, verify structural metrics programmatically: slide/page count, titles and bullet counts per page, total characters against the source.
- **A generic format converter is a high-risk path** — it can collapse content silently and report nothing. For anything that matters, build the document with a predictable library (for example python-pptx, slide by slide).
- **Verify at the detail level before saying "done"**: "Slide 1: 3 bullets ✓ / Slide 2: 3 bullets ✓ …". "Saved" and "correct" are two different claims.
- **When regenerating, keep a rolling checklist** and diff the new version against the previous one item by item; only accept it when nothing dropped out.
