### Your harness: Pi

Before launching, establish that the `background` tool is available and that your session stays alive after its acknowledgement. A one-shot print/JSON process is not a persistent assistant. A missing capability is an installation problem: explain that your Pi session needs `pi install npm:@alignfirst/pi-jobs`. Do not substitute a blocking bash call, shell `&`, `nohup` or a detach wrapper, and do not promise a wake without the facility.

Retain these distinct values for each run:

- The original absolute worktree and this conversation's identity.
- The returned background job handle (`job.id`), which authorizes job status and cancellation.
- A fresh unique per-run `--meta` key, never reused for a successor or a resume.
- The exact session-file path once resolved, including a companion location when applicable.
- The agent's conversation ID (`sessionId`) for resume. It is neither a job handle nor a run-file path.

Prepare the literal delegated prompt in a UTF-8 file, then launch the ordinary quoted shell command through `background` with `action: "start"` and `cwd`. Supply `--quiet --meta <unique-run-key>` yourself. This example assumes that `/tmp/alignfirst-request.txt` already contains the request. Generate a fresh key for every launch; the UUID below illustrates one run:

```json
{"action":"start","command":{{BACKGROUND_COMMAND_JSON}},"cwd":"/srv/projects/example","label":"coding run"}
```

For resume, use `{{CMD}} code resume <sessionId> --message-file <path> --quiet --meta <fresh-run-key>` from the original worktree. A Pi agent must resume from its recorded directory. Use safe shell quoting for paths and options; never interpolate raw user text into a command. A quoted heredoc with `--message-file -` is another literal-input route.

Retain the handle, key and cwd as soon as start returns; do not wait for the `Session file:` control line. End the launch turn with an acknowledgement in the user's language, and call no tool after it. A completion notice is only a wake hint.

On a notice, the read of the run follows an ownership check:

1. Query `background` with `{"action":"status","id":"<returned-job-id>"}` first. This event-triggered ownership check is not a waiting or polling loop. Disregard an inactive origin or an unknown, retired or cleared handle: it can be a stale native notice after clear, navigation or reload, and it authorizes no workflow action. A still-running job authorizes no completion report.
2. For a current-owner terminal job, run `{{CMD}} code status <exact-file> --result` from its original worktree. If the path is not yet known, use `{{CMD}} code status --meta <unique-run-key> --result` there. Resolve the returned `sessionFile:` relative to that worktree when necessary, retain its exact path, and use that path thereafter. Never fall back to the newest workspace or ticket run when identity is unknown. A launch can fail before creating a run file; report that failure instead of choosing another run.
3. This response is authoritative. Inspect the background output with `action: "output"`, or the durable transcript, only for a specific diagnostic need.
4. Continue authorized verification and dependent work, or ask genuine user questions and report authentication failures or blockers. Record which outcome you handled, so that a repeated notice cannot duplicate reporting or launch successor work twice.
   Never rerun coding merely to retry reporting.

A notice can arrive late, twice or not at all: validate ownership as above.

Cancel through `background` with `{"action":"stop","id":"<returned-job-id>"}`.
