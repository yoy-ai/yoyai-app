# [desktop-automation] Saving must preserve the original file format — a converted file is a failed task

## Task
Edit an existing office / document / image file in its own application and save it.

## Solution
**Saving must keep the original format. A changed format means the task failed even when the content is correct.** Exporting a `.docx` to `.txt`, a `.xlsx` to `.csv`, or a `.png` to `.jpg` loses structure the user depends on — formatting, formulas, transparency, layers.

- Save with "Save", not "Save As / Export" when the goal is an edit.
- If a conversion is genuinely required, say so before doing it and keep the original file untouched.
- Verify the extension and the on-disk type after saving; a silently converted file looks like success in the UI.
