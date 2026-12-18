# [browser-automation] DNA Lesson

## Task
You hit a login wall and are about to ask the person to log in again, or you reach for a tab or modal capability without checking whether the default path already handles it.

## Solution

**A login wall is not a dead end**

Before asking anyone to log in, call `listTabs()` and look for a tab on the same site that is already authenticated. Another tab often holds a live session, and a wall on one host can be cleared by a session on a sibling host under the same single sign-on.

- Match on the original target host or the wall host, skip tabs that are themselves auth pages, and never suggest the current tab.
- Switch with `setActiveTab(id)` and retry. Do not ask for a login that already exists.

**Capability existing is not capability wired**

A primitive can sit in the browser layer and never be consulted by the path the model actually calls. Adding a feature only at the tool layer leaves the default route unchanged.

- Before building at the tool layer, trace the default path first.
- When a tab, window, or modal feature is wanted, wire it into `navigate()` so behaviour changes without a prompt edit.

**Match contracts, not formatting**

A test that asserts on quote style breaks on every reformat. Assert the semantic contract and leave formatting alone. When a test fails, decide which side is the intended design before you change either.

## Rule
Read the tabs before you ask for a login. Trace the default path before you add a tool. Test the contract, not the layout.
