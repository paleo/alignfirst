---
"alignfirst": minor
---

Made `alignfirst dispatcher run` retry a failed turn after 1, 5 and 15 minutes, and wait out a usage limit for up to 35 days: it probes the refused profile and model, then restarts the dispatcher and its assistants by itself. Added a log of each dispatcher session, shown by `alignfirst dispatcher logs`. The assistant store has a new format, which an earlier release on the same machine cannot use.
