# [browser-automation] Before automating an admin console, climb the API-first ladder

## Task
Automate an admin console or dashboard (a shop admin, an ads panel, a hosting
control panel, an analytics UI) that means many clicks through a slow web UI.

## Rule
Climb this ladder IN ORDER. Grinding the UI when an API exists is a failure mode,
not persistence.

1. **Official API or app token** — most consoles let the owner mint a token in a
   few minutes. One authenticated GraphQL/REST call then replaces hours of UI
   automation. When a token route exists it always wins.
2. **The console's own first-party API** — its frontend talks to
   persisted-operation endpoints with the user's session cookie. Replaying those
   fetches (`credentials: "include"`) reads data the UI hides.
3. **Trusted input on the real session** (`browserMode=user`, a profile
   snapshot) — only when no API exists.
4. **OS-level clicks** — last resort: slowest and most fragile.

## Do
Proposing step 1 is part of the job: tell the owner "this console has an API —
a few minutes to set up a token and this becomes one call".
