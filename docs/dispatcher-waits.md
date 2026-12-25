---
title: Dispatcher Waits
summary: How the dispatcher supervisor retries a failed turn and waits out a usage limit, and what restarts after the limit.
read_when:
  - changing the retries of a failed turn or the wait for a usage limit
  - debugging a dispatcher that did not restart after a usage limit
---

# Dispatcher Waits

The supervisor of a dispatcher ([Dispatcher Supervisor](dispatcher-supervisor.md)) holds back what failed until an attempt passes: a turn that failed, or everything that a usage limit refuses. Paths are relative to `packages/alignfirst`.

## Failed Turns

A turn that fails opens a **wait**: the supervisor holds the turn back until an attempt passes, or gives up. A wait and its attempts are rows of the assistant store (`dispatcher_wait`, `dispatcher_attempt`), and the failure that opens a wait is its first attempt. The supervisor keeps no wait in memory, and `dispatcher status` prints the open ones. `src/dispatcher/turn-wait.ts` holds the schedules.

The supervisor retries a failed turn after 1, 5 and 15 minutes, while the assistants keep running, then gives up. The first turn of a `dispatcher run` is retried like any other, since a service may start the dispatcher during an outage. The failed turn may have acted, so the message of its retry asks for a check of the state before any action is repeated. The first turn after a restart asks for it too, when the retries or a usage limit held the turn. `dispatcher send` brings the planned attempt of each open wait to the present, since a message may tell that the cause is repaired. The retries end with the supervisor.

These failures get no retry, and end the supervisor:

- An expired login or a refused launch.
- A turn that a signal stopped. Someone may have meant it, and the agent of a killed turn may still run.

## Usage Limit

A usage limit refuses a profile and a model together. A weekly limit of one model leaves the other models of the account, and another profile may be another account. The **pair** of a turn or of an assistant run is the profile and the model that it runs on. A turn or a run that ends with [`exitReason: usage_limit`](assistant-coding-sessions.md#usage-limit) is refused: it opens the wait of its pair, or joins the one that blocks it. Several waits may be open, beside the retries of a failed turn. A limit of the whole account opens one per model in use, each after a refusal of its own.

The pair of a run is stored when it is queued (`resolved_profile`, `resolved_model`). The pair of the turns comes from the options of `dispatcher run`, resolved once at its start.

**Hold.** While a wait blocks its pair, the queued runs on that pair stay in the queue. So does the turn, when the dispatcher runs on that pair. The other runs start, and a dispatcher on another pair keeps its turns.

**Refused run.** A run that a limit refused returns to the queue under its number, where the wait holds it. No event tells the dispatcher, which would spend a turn on it. The crash repair does the same for a run that was refused after its supervisor was killed. `takeUpRun` (`src/dispatcher/turn-message.ts`) reads in the record of the run how it starts again:

| Refused run | Next start |
| --- | --- |
| It received a response of the model. | It resumes the session. Its message tells the assistant to read each pending agent run, to resume those that stopped and to launch its waits again. |
| Its record has no context size, and no reason for it: no response came. | Unchanged, with the same message. The run did nothing, and its native conversation may not exist. |
| Nothing in its record tells whether a response came. Grok Build never measures the context size, and Pi reports a size of zero for a refused request. | It resumes the session, since the run may have worked. |

**Probe.** A refused turn leaves its message in the native conversation that it resumes. While a wait blocks its pair, the supervisor therefore tests the limit with a probe, `dispatcher __probe`. It sends one short prompt through the [one-shot run](watch-architecture.md#the-judge), on the harness, the profile and the model of the wait. It runs from a private directory under `<home>/.alignfirst/`, where no other user can write the project settings of the harness. It has no role in its prompt and no session file, and Claude Code keeps no native session of it. The supervisor reads no quota: a reading cannot tell that a turn will pass.

| From the start of the wait | Probe |
| --- | --- |
| Up to 5 hours | Every 15 minutes |
| Up to 7 days | Every 6 hours |
| Up to 35 days | Every week, then the wait is [given up](#giving-up) |
| Whenever the harness announces the reset | One more, 2 minutes after it |

The regular probes never wait for the announced reset: the user may reset a quota by hand before it, away from the machine.

| Event | What follows |
| --- | --- |
| A probe passes | The wait no longer blocks its pair: the held runs start, and so does the turn, in the session of the dispatcher. |
| A probe is refused | The next probe of the schedule. |
| A probe fails for another reason | A probe after 1, 5 and 15 minutes, then the schedule again. A probe touches nothing, so a network error or an expired login never ends the supervisor. |
| A probe cannot start, as on a profile that the settings no longer hold | The same. Its diagnostic comes from the CLI, and goes to the log and to its attempt row. |
| A turn or a run on the pair ends without a refusal, after a probe that passed | The wait ends. |
| A turn or a run on the pair is refused after a probe that passed | That is a new limit: the wait ends, and another one opens with a fresh schedule. |
| The turn fails for another reason | The [retries of a failed turn](#failed-turns). |

**Restart.** The wait outlasts the supervisor, which leaves it open without a planned attempt. The next `dispatcher run` therefore probes at once, and keeps the schedule of the wait. It probes the pair of the wait, whatever profile it was started on.

**Reasons.** Each attempt stores its exit reason. A usage limit is quoted, and no other provider error is, since it may hold a credential.

### Giving Up

After the last probe, what follows depends on the pair:

- **The pair of the turns.** The supervisor ends, since the dispatcher cannot work.
- **Another pair.** The queued runs on it fail, each with an event that quotes the last attempt. The supervisor goes on.

### Doubted Limit

A refusal may be no limit at all, such as a failure wrongly classified. Its probes pass, and the run would start again for ever. `isDoubtful` (`src/dispatcher/turn-wait.ts`) therefore reads the last three waits of the pair. When they opened within a day and nothing confirmed a limit, the next refusal counts as a plain failure: a run ends with an event, and a turn gets the [retries of a failed turn](#failed-turns).

Two facts confirm a limit: a refused probe, and an announced reset that came before the probe that passed. Three resets by hand within a day, each before the first probe and before the announced reset, therefore look like a false limit.

### What Restarts After the Limit

The limit usually stops every session of the account at once:

| Session | Resumed by | What it finds |
| --- | --- | --- |
| Dispatcher | The supervisor | Its conversation, the events of the refused turn, and a message that says that a usage limit refused the previous attempt. |
| Assistant on a ticket | The supervisor, which holds its run in the queue | Its conversation, its assistant ID and its watches. Its harness is a new process, so no completion of an earlier background task wakes it: the message of the resume tells it to read each pending agent run. |
| Agent run | Its assistant, with `code resume` | Its conversation. The delegation guide names `usage_limit`. |

These cases do not restart by themselves:

- An agent refused while its assistant is not. The assistant waits for the reset by its own means.
- An agent run that outlived its assistant. Its completion wakes nobody, and it cannot be resumed while it runs.
