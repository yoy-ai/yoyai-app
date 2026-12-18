# [scheduling] Parsing "every Monday at 9am" — extract every unit, then verify the next fire date

## Task
A user asks in natural language to create a recurring task ("every Monday 9am", "remind me each Monday"), and the schedule must actually fire on the day they said.

## Solution
- **Parse each semantic unit separately**: frequency + target weekday + time + timezone. "every Monday" is not satisfied by matching the word "every" and stopping — if the weekday is missing from the parse, the schedule is wrong.
- **Make the fallback explicit**: if a field cannot be parsed, ask the user rather than filling it with a default. "Every Monday" silently becoming "daily" fires seven times too often, and a wrong schedule is usually invisible until it misbehaves.
- **Verify the next fire against a calendar before declaring success**: compute the next trigger and check it semantically — is it really the coming Monday? Is the time right in that timezone, including daylight saving?
- **Show the actual schedule back to the user** ("next: Monday November 9, 09:00"). It is the cheapest guard there is: the user spots a bad parse instantly.
- **Test the synonyms**: "every Monday", "weekly on Mondays", and the same phrase in another language must all produce the same next fire. "Weekday" and "Monday" are different concepts.
- **Log every fire** (task id + timestamp) so a wrong recurrence can be audited later, instead of waiting for a user complaint.
