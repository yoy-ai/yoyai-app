# [browser-automation] DNA Lesson

## Task
You auto-dismiss a popup chain, or you commit a source fix and move on without reading it back.

## Solution

**DOM presence is not visibility**

`querySelector` returns the first match in document order. A dismissed modal usually stays in the DOM with `display:none`, so it permanently blinds every detector built on `querySelector`. Chained popups then go unnoticed.

- Query with `querySelectorAll` and pick the first element that is actually visible.
- Filter detector code by visibility, never by existence alone.

This class of bug survives unit tests, because unit tests prove the chain logic and not the rendered page. Only a real-browser end-to-end run catches it. Treat a real-browser run as the only proof for modal handling.

**A successful commit can swallow the patch**

A pre-commit formatter can reformat staged source until it is identical to HEAD, so the commit reports success while carrying only the test file.

- After every commit, read the change back from git itself: `git show HEAD:<file>` and search for the marker you just added.
- Never treat commit success alone as proof the change landed.

## Rule
Two read-backs, every time: read the DOM for visibility, read git for the patch. Both failures are silent, and both look like success.
