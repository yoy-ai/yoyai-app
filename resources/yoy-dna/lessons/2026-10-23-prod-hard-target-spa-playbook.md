# [browser-automation] Hostile single-page apps — the wall each failure is, and its counter-move

## Task
Automate a heavy single-page admin app (React + web components + cross-origin
app iframes). Controls go missing, clicks miss, typed text resets, or a command
"runs" with no effect.

## Rule
Name the wall first — each one looks like "button missing" but needs a different
move. When the same wall blocks you for hours, upgrade the tool class (an API
route, trusted input, a browser bridge); do not just try harder.

| Wall | Counter-move |
|---|---|
| Click lands, nothing happens | Synthetic events are untrusted — use trusted input. |
| Element exists but cannot be found | Walk `shadowRoot`, or use the accessibility tree, which pierces it. |
| Cross-origin app iframe unreadable | (a) the app's own API with the same session cookie; (b) attach to the out-of-process frame; (c) an extension content script with `all_frames: true`. |
| OS-level click "hits", nothing happens | Check the tool's own syntax, then recompute coordinates — accessibility screen coordinates are not viewport coordinates. |
| Popover lives under 10 seconds | One uninterrupted chain: open → act → confirm. Re-resolve coordinates right before every press. |
| Control renders only some of the time | A fresh navigation re-mounts the app. Two fresh loads beat any length of waiting; never poll a render that is not coming. |
| Typed text is reset by the app | Native value setter (`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set`) plus an `input` event, or CDP `insertText`. |
| Parallel workers fight over one browser | One window, one tab per lane; keep request-based verification off the browser that the UI lane is using. |
| Multiline `osascript -e` fails | One command per `-e`, single-line JXA, or write a `.scpt` file. |
| `focus_window` by title fails | Window titles drift — enumerate through the accessibility tree or the tab list. |
| Navigation "fails" with an empty error | The page may be a login wall or an OAuth redirect — check the final URL and body before assuming it loaded. |

## Verify
Snapshot the URL and a body-text prefix before the action and compare after.
No change means no effect — report the miss, never claim success because the
command ran.

## Related
- `prod-mutation-observer-over-blind-polling` — how to wait for the page to settle.
- `prod-api-first-ladder` — check for an API before touching any UI.
