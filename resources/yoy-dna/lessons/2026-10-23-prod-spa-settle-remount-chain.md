# [browser-automation] In a heavy SPA: settle before acting, re-mount a zombie render, run short-lived dialogs as one chain

## Task
A control is missing, a click lands on the wrong element, or a dialog has already
closed by the time the next step runs.

## Root cause
Three different failures that all look like "button missing":

1. **Acting too early** — the app is still fetching; selectors resolve against
   stale nodes.
2. **A zombie render** — the client router is stuck, so the control will never
   appear. No amount of waiting fixes it.
3. **Acting in slices** — the dialog lives under 10 seconds; the second tool call
   arrives after it is gone.

## Rule
- **Settle first**: wait for network idle or a MutationObserver quiet window (no
  DOM change for ~800ms). A fixed sleep is not a wait.
- **Missing control → fresh navigation.** Navigating away and back re-mounts the
  app. If it is still missing, do a second fresh load — two fresh loads beat any
  amount of waiting.
- **Short-lived dialogs → one chain**: open → act → confirm as a single
  uninterrupted script, with targets re-resolved before every press (layout
  shifts between resolve and press equal a miss).
- **A chain that fails part-way leaves unknown state.** Re-open and rerun the
  whole chain; never "continue from step 3".

## Verify
Snapshot the URL and a body-text prefix before the action, compare after, and
report a miss honestly when nothing changed.

## Related
- `prod-mutation-observer-over-blind-polling` — the settle mechanism itself.
- `prod-hard-target-spa-playbook` — the full wall/counter-move table.
