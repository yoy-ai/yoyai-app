# A gate that matches the wrong key never fires

**Date:** 2026-11-09
**Area:** perception / enforcement / testing

## The shape of the bug

`perception-governor.preflight()` was wired into the dispatch choke point and had
unit tests. It looked done. It was inert.

It read cached state with the exact key it guessed:

```js
const entry = read("desktop", { key: args.app || "*" });
```

But the writing lane filed its entry under the app it actually read:

```js
record({ surface: "desktop", key: "Safari", source: "a11y", payload: tree });
```

`take_screenshot({})` has no `app` argument, so it looked up `desktop:*`, missed,
and returned `blocked: false`. The enforcement never fired in production — while
every test passed, because the tests recorded with the same key they queried.

## Why the tests did not catch it

The test wrote `key: args.app || "*"` too. **A test that mirrors the production
call site's mistake cannot detect that mistake.** The fix is to assert the
behaviour the user cares about — "is fresh structured state available for this
surface?" — not the internals both sides happened to agree on.

## The fix

`preflight()` now falls back to the freshest still-valid entry for that surface,
ignoring the sub-key (`_readFreshest(surface)`). Exact key first, then surface.

Pinned by `perception-governor-keymatch.test.js`, which deliberately records
under `"Safari"` and queries with no `app` — the case that used to slip through.

## Two related lessons from the same session

1. **A second private extractor is a silent downgrade.** The CDP lane hand-rolled
   its own page representation instead of calling the shared
   `page-representation` module, so only the Playwright lane got the structured
   shape, token estimate, and password filter. Two extractors = two contracts =
   guaranteed drift. CDP now shares the module (with an HTML fallback when the
   structured DOM walk fails).

2. **Verify the plan against the repo before starting it.** This session opened
   by planning to "wire the governor in", and the wiring had already merged. Read
   `git log` and `grep` the call sites first; a plan copied from an old analysis
   wastes the whole first pass.

## Checklist for any future enforcement gate

- Does the gate read what the *writer* actually wrote? (Compare key construction
  on both sides.)
- Is there a test that exercises the *production* argument shape (the one with
  missing optional args), not a conveniently complete one?
- Is there a measurable counter (`avoided`, `pixelShare`) so "it fires" can be
  proven with a number instead of a feeling?
