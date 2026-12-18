# [shell-ops] Background downloads: detach properly, verify the bytes, never trust the exit code

## Task
Download a large file (hundreds of MB) without blocking the conversation — run it in the background, then confirm the file really landed intact.

## Solution
- **Detach for real**: `nohup <cmd> > log 2>&1 &` on macOS/Linux. A plain `&` can be killed when the shell session ends — zero output, zero error, no file.
- **Write to a persistent location** (the workspace or project directory), never `/tmp`: `/tmp` is cleared on reboot and the download is wasted.
- **Verify three things when it finishes**: the file exists (`ls -la`), its size matches the expected byte count (from `Content-Length` or the known size), and the download log contains no error. **"Exit code 0" alone is not evidence** — the process can exit cleanly having written a truncated file.
- **If the size is wrong, download it again**; never use a truncated file.
- **Windows**: `Start-Process -NoNewWindow` or `Start-Job` gives the same detachment; verify with `Get-Item … | Select Length`.
