# [llm-behavior] Parallel Track — Browser + Desktop Are a Combo, Not a Fallback

## Task
A job spans two surfaces at once: a web page and a native app, such as filling a web form while a native export dialog needs a click.

## Lesson
Running browser automation and desktop automation side by side is a combination technique, not an escalation path.

- Escalation (vertical) is for failure: the current tier did not work, so move to the next.
- Parallel track (horizontal) is for task shape: the job itself spans web and native.

## Execution pattern

1. Read state on both surfaces first, by structure and not by pixels: the browser via `web_get_text` / `web_get_html`, the native app via `a11y_snapshot` / `a11y_find`. Reach for `take_screenshot` only for a genuine pixel need (canvas, WebGL, visual proof), never as the routine way to see what is there.
2. Alternate in small steps: browser type, desktop `a11y_click`, browser verify.
3. Re-sync between tracks by re-reading structured state (DOM text or the accessibility tree). Never assume the other surface stayed still while you worked. A screenshot is the last resort for a re-sync, not the default.
4. Coordinate by state: read the native confirmation inside the browser loop before the final submit.

## Anti-patterns

- Serialising a naturally interleaved task (the whole browser part, then the whole desktop part): stale-state failures collect at the seam.
- Treating "needs both" as "escalate to desktop": that silently drops the browser track.
