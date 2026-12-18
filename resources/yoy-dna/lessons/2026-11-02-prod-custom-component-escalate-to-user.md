# [browser-automation] A custom web component that reverts is a job to hand back, with a precise handover

## Task
Fill a web form whose controls are custom: a price dropdown, a bespoke select, a Shadow DOM or framework component. The value goes in, Save is pressed, but leaving the page reverts it.

## Solution
- **Custom components often commit a value only on a real user gesture.** Synthesised events, assigning `.value` directly and even synthetic keyboard events may be rejected — frameworks (Angular and others) discard untrusted events.
- **Stop after two or three legitimate approaches fail** (native setter plus an event sequence, keyboard navigation, injecting into the child frame). Never loop "try again" indefinitely; a heavy page can make the JS itself time out and retries only make it worse.
- **The acceptance test is persistence**: navigate away and back — the value must still be there. "Filled and pressed Save" is not "saved"; with auto-save you cannot observe, treat it as unsaved.
- **Hand back to the user at the second-level of detail**: which tab, which two clicks, which value (for example "Base price → AUD + 0 (Free); your own click will save it instantly"). Everything else stays automated — do not hand over the whole order.
- **Write the remaining steps and the prepared content** (descriptions, keywords) into a file so the user can copy and paste.
