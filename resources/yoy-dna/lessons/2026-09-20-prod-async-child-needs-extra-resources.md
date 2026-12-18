# [node-electron] A Python worker inside an ASAR archive cannot be spawned

## Task
Text-to-speech failed after packaging, although it worked in development. The speech resources directory was empty in the build.

## Solution
Two defects. The `workerPath` pointed inside the ASAR archive, and a separate Python process cannot read an ASAR's internal paths. Separately, the `resources/kokoro` directory was listed in the packaging config but contained no files, so the build shipped an empty folder.

The fix had three parts: exclude `*.py` from the `files` list, move the worker and its resources to `extraResources` so they land as real files on disk, and change `tts.js` to resolve its path in a pack-aware way, checking whether the app is packaged before building the path.

The rule: any child process spawned by the app, whether Python or a native binary, must live in `extraResources` and be located through a pack-aware path. Anything inside the ASAR is visible only to Node's `fs`, not to an external executable.
