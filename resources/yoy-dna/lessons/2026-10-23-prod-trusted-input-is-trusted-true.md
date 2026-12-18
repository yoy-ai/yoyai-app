# [browser-automation] Synthetic clicks are silently ignored — use trusted input when a page refuses to react

## Task
Click, type or submit in an admin console, a React/Vue single-page app or an
anti-bot page. The script reports that it clicked, but nothing happens — no
error, no state change, every time.

## Root cause
`el.click()` and `dispatchEvent(new MouseEvent(...))` produce events with
`isTrusted === false`. Those pages ignore untrusted events on purpose. Nothing
you do in page JavaScript can change that flag.

## Rule
Use the browser's real input pipeline (`browser_trusted_input`) — the page then
receives `isTrusted: true` with default actions intact.

- `click(selector)` — resolves the element (walks open shadow roots), scrolls it
  to the centre, then hover → press → release. `mouseMoved` must come BEFORE
  `mousePressed`; many widgets only arm on a real hover.
- `click_coords(x,y)` — viewport coordinates, for popovers that live under 10
  seconds and for canvas-rendered widgets.
- `type(selector,text)` — trusted focus plus CDP `insertText` (CJK-safe); if the
  value does not land, use the native value setter and dispatch an `input` event.

## Decision ladder
1. Ordinary site → `web_click` (cheapest).
2. The click lands but the page ignores it (no console error, no state change) →
   `browser_trusted_input`.
3. The element is only reachable by walking shadow roots → `browser_trusted_input`.
4. The tool returns `fallback:"dom"` (no input session available) → go back to
   `web_click`; do not retry trusted input in a loop.

## Verify
After any click method, re-read the page state (URL, body text, element gone)
before calling it done. A click with no state change is a miss, not a hit.
