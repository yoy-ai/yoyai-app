# [shell] Sending a file to a remote machine intact: base64, then verify three ways

## Task
Place or edit a file on a remote machine (over SSH, in WSL, through a jump host) whose contents include quotes, backticks and multi-line code — and guarantee what arrives is byte-identical to the original.

## Solution
- **Recognise the nested-quoting failure**: content passing through SSH and heredoc layers is unquoted once per shell layer. The classic death is code without a heredoc wrapper being swallowed by the remote bash.
- **The most reliable channel is base64**: `base64 < patch.py` locally → send the string → `echo <b64> | base64 -d > target.py` remotely. Zero quoting risk, and large files can go in chunks. It also works where `scp` is unavailable.
- **Second choice is a stdin-piped script**: write a standalone script file and use `ssh host "bash -s" < script.sh` — never build a very long inline command (truncation and quoting risk together).
- **Verify three ways before saying "deployed"**: (1) run a syntax check remotely (`python3 -m py_compile`, `bash -n`, `node --check`); (2) grep for a content marker proving the new section is present; (3) confirm the file's size or checksum.
- **Back up before editing a remote file** (`cp file file.bak-<tag>`) so a corrupt transfer can be restored immediately, rather than leaving a half-broken file for the next reloading process to eat.
