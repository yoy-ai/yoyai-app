# Security Policy

## Supported versions

YOY AI ships as a desktop app that users install locally. Security fixes are released
for the **latest stable release** of each platform track.

| Platform | Latest | Supported |
|---|---|---|
| macOS | 1.7.x | ✅ |
| Windows | 1.7.x | ✅ |

Older versions are not patched. Users are expected to update through the in-app
updater.

---

## Reporting a vulnerability

**Please do NOT open a public GitHub issue for security problems.**

Email **security@yoyai.io** with:

1. A description of the issue and its impact
2. Steps to reproduce (or a proof-of-concept)
3. The YOY version and platform (`Settings → About`)
4. Whether you want public credit

### What happens next

| Stage | Target |
|---|---|
| Acknowledgement of your report | within **3 business days** |
| Initial assessment and severity triage | within **7 business days** |
| Fix released (critical / high) | within **30 days** |
| Fix released (medium / low) | next scheduled release |
| Public disclosure (coordinated with you) | after the fix ships |

We will keep you informed at each stage. If we cannot meet a target, we will tell you
why rather than going silent.

### Scope

**In scope**

- The YOY desktop app (macOS / Windows)
- Credential handling and the local secret store
- The permission / approval system for agent actions
- Anything that lets a web page or a third-party tool escape its sandbox and act on
  the user's machine without approval

**Out of scope**

- Vulnerabilities in third-party AI providers' APIs (report those to the provider)
- Issues that require an already-compromised local machine or physical access
- Social engineering of the user
- Denial of service from deliberately malformed local config the user wrote themselves
- Reports produced solely by an automated scanner with no demonstrated impact

### Safe harbour

We will not pursue legal action against researchers who:

- Act in good faith and make a reasonable effort to avoid privacy violations,
  data destruction, or service interruption
- Only interact with accounts and data they own or have explicit permission to test
- Give us reasonable time to fix the issue before public disclosure

If a third party brings action against you for such research, we will make it clear
that your conduct was authorised under this policy.

---

## Handling of user secrets

YOY is built around users bringing their own API keys ("BYOK"). Design rules we
enforce:

- API keys are stored in the operating system's native secure storage
  (macOS Keychain / Windows Credential Manager) or an encrypted local store — never
  in plaintext inside the repo or in a world-readable file
- Keys are never sent to YOY AI servers; calls go directly from the user's machine to
  the provider they chose
- Keys are never written to logs, telemetry, or crash reports
- Redaction is applied to any diagnostic output that could contain a credential

If you find a path that violates any of the above, treat it as an in-scope
vulnerability and report it privately.
