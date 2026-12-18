# [node-electron] Reading a binary document as UTF-8 destroys it before extraction

## Task
A file-reading tool returned garbage when handed a PDF, DOCX or XLSX file. A document-extraction library was already installed but never invoked.

## Solution
The reader called `fs.readFileSync(path, "utf8")` on every file. Binary formats are not valid UTF-8, so the bytes were mangled into replacement characters before any extractor saw them. No downstream parser can recover from that.

The fix was to detect the binary document types at the top of `_readFile` and route PDF, DOCX, XLSX and PPTX to the extraction library, which wraps `pdf-parse` and `mammoth`, and return its output instead.

The rule: never open an unknown file as text. Branch on extension or magic bytes first, and hand binary formats to a dedicated extractor. The verification was an end-to-end run against one real DOCX and one real PDF, five checks, all passing.

## Why it bites
The failure looks like a broken extractor, because the garbage arrives at the parser. The damage happens one line earlier.
