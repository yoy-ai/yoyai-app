# [browser-automation] DNA Lesson

## Task
You are waiting for a combobox, autocomplete list, spinner, toast, or route change to appear in a page before reading from it.

## Solution
Do not blind-poll the DOM on a fixed sleep interval. Blind polling always pays the worst case: 12 polls at 150ms costs 1.8s even when the options rendered in 50ms.

Use one evaluate call that carries a `MutationObserver`:

1. Check for the target first with `querySelector`. If it already exists, resolve immediately (zero-latency fast path).
2. Otherwise observe DOM mutations and resolve the instant the target renders.
3. Keep a hard cap (about 1.5s) so a target that never appears still returns instead of hanging.
4. Call `disconnect()` on the observer when done so no leak is left on the page.

This drops the wait from a median of about 450ms to under 150ms, and turns 12 round-trips into 1.

## Rule
Never poll for a DOM change on a timer when a `MutationObserver` can push the change to you. The same pattern covers waiting for a spinner to disappear, a toast to appear, or a route to change in a single-page app.
