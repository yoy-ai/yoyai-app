# [node-electron] A relative `require` resolves against the SCRIPT's directory, not your shell's cwd

## Task
`node -e "require('./src/x.js')"` or a throwaway script that requires a project file fails with `Cannot find module '…'`.

## Solution
- **A relative path resolves against the directory of the script that is executing**, not the shell's working directory:
  - `node -e "require('./a.js')"` resolves against the **cwd** (there is no script file);
  - a saved script `tools/run.js` with `require('./a.js')` resolves against **tools/**, so it looks for `tools/a.js`.
- **Choose the form that matches what you mean**: `path.join(__dirname, ...)` for a file next to the script; `process.cwd()` when the path is genuinely relative to where the user ran it.
- **A node-project script should not depend on cwd** unless it says so — that is why the same command works in one directory and fails in another.
