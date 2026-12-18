# [browser-automation] Scouting a web form before submitting, and recovering from a rejection

## Task
Fill in and submit a form on someone's behalf (an order, an application, a customer record update), especially when values must be cross-referenced from another page.

## Solution
- **Before submitting, read the page's raw HTML** (view-source or a raw fetch) to get the real field `name` attributes, the form endpoint and any hidden fields. Never infer from UI labels.
- **Do not copy example values from the instructions** (a customer ID format, for instance) — fetch the real value from its source page (customer list, product table) first.
- **Cross-referencing across pages needs semantic matching, not string equality**: one page says "East", another "Eastern" — possibly the same thing. When they do not match, check every candidate before deciding.
- **A server rejection is a normal part of the flow**: read the rejection error character by character for which field is wrong and why, **fix every flagged field at once**, then resubmit — not one field per attempt.
- **After resubmitting, confirm the server's acceptance reference actually exists** before claiming success.
