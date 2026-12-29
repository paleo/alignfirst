---
"alignfirst": minor
---

Added the ticket handover: an interactive coding-agent session, outside Codex, hands a ticket over to a non-interactive assistant that it starts for the ticket, relays its questions and watches its PR/MR. The new setting `ticketHandover` of `~/.alignfirst/settings.json` defaults to `"auto"`: the session hands tickets over by itself from its second ticket. Set it to `"manual"` for a handover on request only. The procedure is in `alignfirst assistant guide ticket-handover`.
