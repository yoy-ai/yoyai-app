# [python] A helper script named after a stdlib module breaks imports

## Task
A helper script written for inspection or parsing (an inspect/parse/widget-map helper) sits in the working directory, and importing a common library (`dataclasses`, `typing`) immediately raises a circular import or `ImportError`, with a confusing traceback.

## Solution
- **First suspect when an innocent library suddenly fails to import: a script in the working directory whose filename collides with a stdlib module** — `inspect.py`, `email.py`, `json.py`, `random.py`, `test.py`. Python resolves imports from the script's own directory first, so your file shadows the real module.
- **Never name a script with a bare library name**: add a prefix or a verb (`inspect_form.py`, `run_check.py`).
- **Confirm in under a minute**: rename the suspect script and rerun — that either confirms or eliminates it.
- **Every `.py` file in that directory is a mine, including the ones you are not running**, because a third-party library importing the stdlib hits your fake module too.
- **The behaviour is identical on every platform**: switching machines does not make it go away.
