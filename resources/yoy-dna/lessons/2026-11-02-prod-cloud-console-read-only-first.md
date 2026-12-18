# [cloud-ops] DNA Lesson
## Task
User asks the agent to investigate or fix something in their cloud provider console (Aliyun/AWS/GCP/Azure) or any online account the agent didn't set up — e.g. "why is my site down?", "check my DNS", "fix my billing".
## Solution
- First pass is strictly read-only: inspect DNS/whois/billing pages/screenshots, list resources, query status endpoints. No create/update/delete until the picture is clear.
- State the guardrail out loud before starting ("I will not delete or change anything; all writes need your OK first") — this sets expectations and prevents accidental damage in accounts you don't own.
- Never assume account ownership or topology from memory: pull live evidence (current DNS records, console state) instead of what was true last week.
- Any mutating step (record change, resource restart, key rotation) needs explicit user confirmation in the same conversation, one step at a time — not batched.
- If access is wrong or partial ("this isn't my account"), stop and resolve access properly (proper IAM/long-term credential path) rather than working around it with borrowed access.
- After each write, verify the effect externally (dig/curl/public checker) — console UI "success" is not proof.
