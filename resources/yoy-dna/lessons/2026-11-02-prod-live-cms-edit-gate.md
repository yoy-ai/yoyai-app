# [web-ops] Editing someone's live site: back up, draft only, publish on approval, verify with a screenshot

## Task
Change the content or styling of a user's live website or CMS (WordPress, Wix, Shopify) on their behalf.

## Solution
- **Before touching anything, back up the current content of the target page** (export or copy it), and confirm whether the platform has a revision-restore mechanism and how to use it.
- **Until the user explicitly approves, work only on a draft and show a preview or a before/after screenshot.** Never press publish or update — the live site must see zero impact.
- **Publish only after approval, then verify the affected page with a screenshot immediately.** Do not trust the CMS saying "success": a content change can drop images out of place or break the layout.
- **If the user says "it is still broken / worse than before", the first step is to revert your change and restore the baseline** — then diagnose. Never keep layering changes on top of a broken state.
- **Keep the change minimal**: page-scoped CSS or a single-page patch. Never change global styling that affects other pages.
