# [file-ops] Verify the tree before and after every file operation

## Task
Copy, move, rename, delete, archive or change permissions on files.

## Solution
**Verify the tree on both sides of the operation — "I did it" and "I did it correctly" are different claims.**

1. **Before:** `ls` the source and confirm it exists, with the name character-for-character.
2. Perform the operation.
3. **After:** `ls` again and confirm the resulting tree matches the request exactly — location, names, count, structure.
4. **Archives:** use the exact format asked for, then list the contents to verify (`unzip -l` / `tar -t`).
5. **Permissions:** set the exact value, then read it back with `ls -l`.
6. Before reporting completion, walk the request item by item against the final tree.
