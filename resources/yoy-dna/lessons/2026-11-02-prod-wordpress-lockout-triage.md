# [web-ops] Login-lockout email floods: find the real attacker behind the CDN

## Task
A user's WordPress site keeps emailing "too many failed login attempts / site lockout" notices, and they want the cause found and the flood stopped.

## Solution
- **First determine whether the site is direct or behind a CDN** by checking the NS/DNS records. Behind a CDN, the IP in the notification is an edge node; the real visitor IP only appears in the origin log header (`X-Forwarded-For`).
- **Get evidence from the security plugin's log page** (Wordfence, Solid Security and similar): attacker IPs, targeted accounts, the attack surface (XML-RPC vs the login page) and the time distribution — not from the notification email text.
- **"Disabled" in a settings page is not proof it is blocked**: an XML-RPC toggle can read as disabled while the server layer (nginx, firewall) does not cover it, and the attack log still shows hits on that endpoint. After the fix, re-check the actual log.
- **One site fixed is not the job done**: a single attack wave walks through every site the same user owns. Ask whether there are other sites and run the same checks on each. Floods of notifications can be turned into a daily digest to cut the noise.
- **Prove the fix with the notification timeline**: compare the lockout email timestamps before and after — the last per-incident email marks roughly when the fix took effect. That is the hard evidence the user can see, stronger than a green light on a settings page.
