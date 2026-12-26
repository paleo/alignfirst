---
"alignfirst": patch
---

Ticket comments now reach the assistant. An assistant reads its ticket again before it creates the PR/MR, and a dispatcher resumes an assistant when a decider commented on the ticket during its run. A dispatcher also leaves a ticket that was closed or canceled during the run. Both say so and ask when a request looks wrong. `dispatcher status` gives the number and the queue time of the last run of each ticket.
