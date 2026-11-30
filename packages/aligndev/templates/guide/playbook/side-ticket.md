# Runbook: Side ticket

For new single-project work where the user explicitly says there is no ticket or asks for a side ticket. Complete `{{GUIDE}} work-files-setup` from PROJECT_PATH, then:

1. Run `{{ALIGNFIRST}} sync`, so identifier selection sees the current shared task set.
2. Run `{{ALIGNFIRST}} ticket --side` from PROJECT_PATH. It creates the ticket directory, and TICKET_ID is the `side-N` it reports.
3. Capture the request under that TICKET_ID, as "Request capture" in your working-session guide describes. A short request is captured too, and the capture records the explicit no-ticket choice.

You own this reservation and the capture; the agent receives TICKET_ID. Do not use `{{ALIGNDEV}} code new --no-ticket`: TICKET_ID must exist before delegation, for the request file and the workspace. Continue with `{{GUIDE}} project-workspace-setup`, with the side ticket as TICKET_ID, then run the coding protocol from the workplace it decides.
