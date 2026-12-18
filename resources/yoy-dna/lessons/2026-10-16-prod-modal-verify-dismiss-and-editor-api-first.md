# [browser-automation] DNA Lesson

## Task
A popup (cookie banner, confirm dialog) blocks the page, or you are typing into a code editor (Monaco, CodeMirror, ACE) and the text never lands.

## Solution

**Read a modal, then act, then verify**

- Read the modal first: list its text and its buttons.
- Dismiss by matching the button text, not by coordinates.
- Re-detect after a short settle. A dismiss is only done when the modal is gone from the page.
- Keep every modal detector on the same selector family so one path cannot see a dialog another path misses.

**Never type into a code editor through the UI**

Synthetic keystrokes into Monaco, CodeMirror, or ACE are silently dropped. Retrying burns time on a surface that cannot accept the input.

- Before typing, check whether the focused element is inside a code editor.
- If it is, stop UI typing and switch to an API-first route (REST, CLI, or a management API).

**Follow an advisory the moment it arrives**

When a capability returns a family-specific advisory such as a modal detected, a code editor detected, or a login wall, act on it at once. The default path already did the detection. Do not blind-retry.

## Rule
Verify a dismiss by absence, not by the click. Never type into an editor through the UI. An advisory is an instruction, not a warning.
