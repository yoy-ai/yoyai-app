# [web-ops] A bulk upload is not live until the account page shows it active

## Task
Bulk-upload a list (keywords, negatives, a CSV) into a web console on someone's behalf: the file is built, the preview shows the rows, and none of it is actually live in the account.

## Solution
- **Success at the file layer is not success in the account.** Before closing out, open the real page (the list page or the account overview) and confirm the entries exist and are active.
- **Check the pending queue after uploading**: the console usually leaves an Apply/Discard dialog. Verify each item — discard stale or duplicate versions, apply the right one. Never blind-apply everything.
- **Re-uploading the same list piles up multiple pending versions.** Clear the old pending entries first and tag the new version (in a label or filename) so the system does not reject it as a duplicate.
- **A platform's general upload channel may not accept every entity type** (negative keywords often need their own entry point). A whole batch rejected 19/19 is usually the wrong channel, not a format error — find the officially documented path.
- **Before telling the user it is live, take evidence from the account page** (the new row's date and content). Do not present an old row from the upload history as the current state.
