# [web-editing] An unclosed HTML comment silently deletes the rest of the page

## Task
Modify an HTML file with a script or patch (especially the head, title or style region), then hand it over for review.

## Solution
- **A single unclosed `<!--` swallows everything after it** — including the entire `<style>` block. The page turns into unstyled plain text and the browser reports nothing.
- **Run a structural check after every patch**: count `<!--` against `-->`, and check `<style>` / `<script>` tags are balanced. A few seconds of `grep -c` covers it.
- **Render the page once before delivery** (open it, take a screenshot) to confirm the layout is really there. A normal file size and complete text do not prove the structure survived.
- **Keep patches small and precise**: place the insertion point next to the target and avoid long text replacements inside the head region — the chance of leaving half a tag or a dangling comment grows with patch length.
