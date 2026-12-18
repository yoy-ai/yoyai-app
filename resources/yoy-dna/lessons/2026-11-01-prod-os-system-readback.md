# [desktop-automation] Changing a system setting requires a readback — the UI showing it is not proof

## Task
Change a system-level setting: volume, brightness, wallpaper, default application, shell configuration.

## Solution
**A changed system state must be read back. What the UI displays is not what is in effect.**

1. **GUI route**: open Settings (or the app) and set the exact value; confirm the toggle or value visually.
2. **For a change that must persist**: write the exact config file (`~/.bashrc`, `~/.zshrc`, …) or use the platform command (`gsettings`, `defaults`, `setx`), **then read it back with a command** and quote that output.
3. **Change only the item the task names.** Every neighbouring setting is out of scope.
4. **When reporting, quote the readback output** — not the command you typed. "I ran this" and "the value is now that" are different claims.
