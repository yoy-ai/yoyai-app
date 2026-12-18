# [browser-automation] Monaco and canvas editors are automation dead ends — go to the API

## Task
Enter code or complex text into a web page: a SQL editor, a Monaco / CodeMirror editor, a canvas-based control.

## Solution
**Monaco and canvas editors are where UI automation dies. Switch to an API or CLI immediately instead of fighting the widget.**

Measured: on the same task, the UI route spent 30+ minutes across five different methods with zero progress; the official Management API finished in four `curl` calls in ten seconds and returned confirmation.

1. **Recognise the enemy**: Monaco, CodeMirror, canvas-based or self-drawn editors. JS injection ✗, clipboard paste ✗, keystrokes never land ✗.
2. **Look for the API route immediately**: an official management API, a REST endpoint or a CLI (`gh`, `supabase`, platform CLIs). One documentation page usually settles it.
3. **Authenticate with an existing token** from the environment or a secrets store — do not re-login through the UI.
4. **Verify with the API's own readback** (`list` / `get`) instead of going back to the UI to check.
