# [desktop-automation] Moving content between files: read first, and treat the file system as the handover point

## Task
Carry or embed content from one file into another (data from a document into a spreadsheet, a range from one sheet to another).

## Solution
**Read first, then write. The file system is the handover point — memory is not.**

1. **Open the source first and read the exact data**: values, formatting, range. Do not estimate.
2. Open the target and place the data at the specified position and format. For plain values use Paste Special (`Ctrl+Shift+V`).
3. **Save the target**, keeping its original format.
4. **Reopen the target to verify the embedded content matches the source** — spot-check at least two values character for character.
5. If either file is unsaved, the task is not complete.
