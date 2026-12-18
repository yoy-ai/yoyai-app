# [media] PDF generation fails when a font family is incomplete — one missing face kills the whole document

## Task
Generate a PDF that contains Chinese text, bold, italic, headers and footers, using a script (ReportLab / fpdf style). The user needs a file they can hand over directly.

## Solution
- **Register all four faces of the family**: regular `""`, bold `"B"`, italic `"I"`, bold-italic `"BI"`. Registering only some of them makes any header, footer or table cell that references the missing face fail — and the failure is not partial.
- **Headers and footers render on every page**: one bad face reference is a 100% failure rate for the whole file, not a half-generated PDF. The command errors out; worse are the paths that degrade silently.
- **Degrade the typeface, never the document**: the `_safe_font()` pattern — if `"B"` is not registered, fall back to `""` and still produce the file. Never lose the document because of a font.
- **Attach renderer patches before the parse loop**: a patch written at the end of the script is attached after parsing has already called the renderer, which raises `AttributeError`.
- **Verify before delivery**: file size > 0, page count as expected, and open one page to look at it (CJK characters must not be hollow boxes □□□).

## Why it bites
The error message looks like a font problem, but the consequence is that the entire document disappears; and because the renderer degrades silently, an agent easily retries the same script without realising the failure is structural.
