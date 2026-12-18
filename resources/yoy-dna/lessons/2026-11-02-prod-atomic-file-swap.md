# [shell-ops] Replace a file atomically: write beside it, then rename

## Task
Rewrite a file that another process may read at the same moment (a config, a state file, a saved document).

## Solution
- **Never write into the live file.** Write the full new content to a temporary file in the same directory, flush it, then `rename` it over the target — `rename` within one filesystem is atomic, so a reader sees either the old file or the new one, never a half-written one.
- **Same directory matters**: a temporary file in `/tmp` may be on a different filesystem, which turns a rename into a copy and loses the atomicity.
- **Never truncate in place** (`open(path, "w")` on the live path). A crash, a full disk or a permission error mid-write leaves the file corrupt with the original content already gone.
- **Preserve permissions and ownership** by copying the mode from the target onto the temporary file before the rename.
- **Read back after the rename**: the file exists, the size is what you wrote, and a checksum of what you read matches what you intended to write.
