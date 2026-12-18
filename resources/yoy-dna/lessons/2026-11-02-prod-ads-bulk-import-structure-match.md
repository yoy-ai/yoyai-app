# [ads] A bulk import that rejects silently is a structural mismatch, not a formatting one

## Task
Bulk-import items into an advertising platform from a CSV (keywords, ad groups). The import sheet shows no errors, rows come back greyed out or marked "Needs review", and the Import button stays locked.

## Solution
- **Export the existing structure from the live account first** (an export of the current keywords, or the desktop editor's local database) and use **existing ad group names character for character** in the CSV. Inventing a name makes every row invalid.
- **In multi-account mode the `Account` column takes the numeric customer id**, not the display name; a name produces "Invalid account specified".
- **Use the editor's vocabulary**: `Status = Active` (the web version says `Enabled`), and copy match types and capitalisation from the official template — one wrong enum value flags the whole batch.
- **An empty error table plus a locked Import button is not "nothing is wrong".** On a structural mismatch (a non-existent ad group) it reports nothing row by row, and editing the CSV repeatedly hits the same wall. Think about structure, not format.
- **Keep the file names unambiguous** when several CSV versions sit on the user's machine — label which is the editor version and which the web version, or remove stale copies, so the user does not import the wrong one.
- **"Applied" is not "in effect"**: check the platform's bulk-upload history for the official status (Finished / Pending / Errors) and the change history for the real row count, then search for one of the new keywords to confirm.
