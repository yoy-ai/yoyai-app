# [automation] Short-lived popovers: open and act inside one execution context

## Task
Automate UI that closes itself: a dropdown ignores the selection, a popover vanishes the moment it opens, the second step inside a modal will not register.

## Solution
- **Short-lived UI (popover, dropdown, context menu) closes on lost focus or after a few seconds** — while scanning the whole accessibility tree takes 3-5 seconds, so by the time the scan finishes the panel is gone. Get the target before opening, or act immediately.
- **A multi-layer flow (click to open a modal → choose inside it → confirm) must run end to end inside one execution context**: a single script that opens, operates and confirms. Splitting it across tool calls loses the panel between them.
- **Coordinates differ every time** (the panel opens elsewhere, a validation message shifts the button): re-read the coordinates after each open, and use them immediately — never reuse a value from a previous round.
- **When coordinates miss, switch to keyboard navigation**: OS-level keys (Tab, arrows, Enter) are real input events, need no coordinates and are immune to a focus-driven close.
- **Verify the effect after clicking** (did the panel close? did the state change?). "I hit the button" and "it took effect" are different claims — a matcher can hit the same button twice and report success both times.
