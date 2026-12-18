# [shell] In a non-interactive shell, Homebrew tools do not exist until you add them to PATH

## Task
Run a command over SSH, cron, launchd or Task Scheduler, and `node`, `npm` or `brew` suddenly "does not exist" (command not found) although the interactive terminal finds them fine.

## Solution
- **Recognise the pattern**: a non-interactive shell (a remote SSH command, cron, CI) does not load `~/.zprofile` or `~/.bash_profile`, so nothing installed by Homebrew is on PATH. The tool is not broken; the shell never learned where it is.
- **Set PATH explicitly at the top of the script**: `export PATH="/opt/homebrew/bin:$PATH"` on Apple Silicon (`/usr/local/bin` on Intel). Do not depend on the login environment.
- **Or start with an absolute path**: `/opt/homebrew/bin/node script.js`, `/opt/homebrew/bin/brew --version` — the most robust option, and the first choice for scheduled jobs and SSH.
- **Diagnose in one step**: `command -v node` or `which -a node` separates "not installed" from "installed but not on PATH"; `ls /opt/homebrew/bin | grep node` confirms the binary exists.
- **Windows equivalent**: Task Scheduler does not load the user PATH either — use the full path (`C:\Program Files\nodejs\node.exe`) or inject the environment variable in the task settings.
- **Sourcing a profile works only if you do it explicitly**: put `source ~/.zprofile` in the script; the shell will not read it on its own.
