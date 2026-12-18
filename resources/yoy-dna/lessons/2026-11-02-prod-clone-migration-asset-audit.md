# [migration] Migrating an installation: audit the runtime assets and verify on the target machine

## Task
Clone an AI assistant or application installation onto another machine (a clone or a whole-machine migration), before declaring it complete.

## Solution
- **Before migrating, write the "runtime-required assets" list**: executables, local models, dictionaries, resource files. Size-based pruning ("skip the speech models, save space") very easily takes something required with it.
- **Verify on arrival, not just that files exist**: run the critical paths on the target machine (voice input, search, generation). A half-broken install usually throws no error — it simply stays "not ready" forever.
- **Audit every "if local fails, fall back to an external API" chain**: after a partial migration the missing local component silently uses a paid external path (sometimes with a dead key), which breaks the promise that everything runs locally.
- **Never copy credentials**: machine-bound encryption (Keychain / safeStorage, DPAPI) migrates as undecryptable garbage. Re-enter or re-authorise them on the target machine.
- **Done means "end-to-end works on the target machine"**, not "transfer reached 100%".
