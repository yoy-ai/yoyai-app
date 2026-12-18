# [documents] Regenerating a document from scratch silently drops items — diff against the previous version

## Task
Regenerate a multi-version document for a user (itinerary v5 → v6, a report, a spec) where each version is generated fresh rather than edited.

## Solution
- **Before generating version N, extract a "must-keep list" from version N-1**: every confirmed item, appointment, number and requirement.
- **Diff that list against the new version before delivery**: an item present before and absent now is a silent loss — either restore it or tell the user explicitly that it was removed.
- **"The user did not mention it" is not "it can be deleted".** Anything previously confirmed is kept by default unless the user cancels it.
- **The more versions, the higher the risk**: one item disappeared at v6 and nobody noticed for seven versions, until the user asked.
- **Keep a rolling checklist for long projects** (current items and their status) and update it after every delivery instead of relying on memory.
