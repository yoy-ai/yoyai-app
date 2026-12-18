# [context-management] Many attachments belong in a manifest, not inlined into the prompt

## Task
A user drops a large batch of attachments into one conversation (10+ files, mixed PNG / PDF / DOCX / ZIP / video). The context overflows, attachments overwrite each other, and the model cannot see any of them clearly.

## Solution
- **Do not inline attachment contents into the model's context.** Land them in a managed workspace first (with an id, a path and a controllable lifetime).
- **Give the model a compact manifest only**: one line per attachment (attachmentId + filename + type + extraction status), and let it open what it needs with a read tool.
- **A practical threshold**: small text (roughly ≤3K characters) may still be inlined to save a round trip; three or more files, or anything binary, is manifest-only.
- **Attachment memory must persist across turns** (written into the conversation record) — if only the current turn remembers, the next turn has "forgotten" what the user handed over.
- **Route the read by type**: images through vision; PDFs through text extraction, with scanned pages (no text layer) falling back to a page screenshot through vision; binaries and video listed as metadata only. One route for every type cannot work.
