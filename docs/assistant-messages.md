---
title: Messages Between Sessions
summary: The model of `alignfirst message` — the addresses, the source, the inbox, the discussions, and how each kind of session reads its messages.
read_when:
  - changing `alignfirst message`, the inbox or a discussion
  - changing `assistant awareness`, or how a kind of session reads its messages
---

# Messages Between Sessions

A session can reach another one while both work. An assistant relays a request of its user to a dispatcher or steers its running agent, and two sessions discuss. One inbox in the [assistant store](assistant-architecture.md#the-assistant-store) serves them all (`src/message/`). A message interrupts nothing: it waits until its target reads it.

`alignfirst message --help` is the user reference: the commands, the targets and the states. Paths are relative to `packages/alignfirst`.

## Addresses

An address is the [caller identity](assistant-runs.md#caller-identity) of a session. A caller without an identity, such as a terminal, a cron or OpenClaw, has no address. It sends messages, and nothing reaches it: no reply, no discussion.

A send needs no running target. The message waits for the next check of its address, and expires otherwise. Only the two targets that look up a running session require one: a ticket and a session file (`resolveTarget`, `src/message/address.ts`). A ticket ID repeats across projects, so a dispatcher that names a ticket reaches only an assistant that it started.

## The Source

The CLI records the sender of each message: its kind, its address, its project and its ticket (`resolveSource`). It reads them from the environment of the sender, from its working directory and from the [live registry](assistant-runs.md#live-registry). Any process of the OS account can forge them. A source is therefore a clue to who speaks, never a proof. No text of the CLI or of the guides presents it as verified.

The guides give no rule per sender or per action. They state three facts and rely on the judgement of the reader:

- The channel adds no weight to the words of a message, and removes none.
- The source is a clue.
- The reader judges from the source and the content.

[Assistant Templates](assistant-templates.md#one-text-for-every-context) names the section that owns them.

## The Life of a Message

```mermaid
stateDiagram-v2
  [*] --> unread: message send
  unread --> read: the target checks
  unread --> taken: a turn of the target dispatcher starts
  taken --> read: the turn succeeds
  unread --> expired: the delay passes
  unread --> cancelled: message cancel
  read --> answered: a reply, or a later message of the discussion
```

The store holds dates, never a state: every reader computes the state from them (`messageState`, `src/message/message-store.ts`). `IS_ANSWER`, in the same file, is the one rule of what answers a message.

Reading is the only delivery. `message check` marks the unread messages of its caller as read in one transaction, then prints them. From the mark on, a sender can no longer cancel them, and no other check prints them. When the output fails, the command marks them unread again.

A message to a dispatcher does not expire: it waits for the next `dispatcher run`.

The IDs of the messages and the discussions are never reused, since sessions, watches and events hold them beyond the pruning of a row.

## Discussions

A discussion links two addresses, so that each message can wake the other side. Each side follows it with a [discussion watch](watch-architecture.md#messages-and-discussions) of its own.

It closes for both sides when one of them closes it, or after 30 minutes without a message. Nothing writes the second closure: every reader computes it (`discussionClosure`). A discussion may thus close while a wait or a long turn keeps a dispatcher from answering. A reply to one of its messages still passes.

## How Each Session Reads Its Messages

| Session | Reads with | Learns it from |
| --- | --- | --- |
| Assistant with an address | `assistant awareness`: the quota warnings, then the output of `message check` | The playbook, when it has awareness |
| Coding agent launched by `alignfirst code` | `message check` | Its prompt, when its launcher has awareness |
| Dispatcher | Nothing: [its supervisor](dispatcher-supervisor.md) delivers its messages as events of a turn | Its guide |
| Caller without an address | Nothing | |

A session has awareness when the setting `awareness` is true. A non-interactive assistant other than a dispatcher has it whatever the setting: nothing else reaches it during its run (`callerAwareness`, `src/assistant/caller-awareness.ts`).

During a run, a dispatcher sends the assistant that it started each new comment of its ticket as a message. It does the same for the PR/MR of a ticket in review. That assistant checks its messages at each resume, which the resume message asks for. Before it opens its PR/MR, it checks them and reads the description of its ticket again. Any other assistant reads the comments again too.

Without awareness, no guide and no prompt asks for the check, and nobody would read an unexpected message. While the setting is off, `message send` accepts only a reply, a message of a discussion, and the targets that read whatever the setting (`readsWhateverSetting`, `src/message/address.ts`): a dispatcher, any other non-interactive assistant, and a running agent that the latter launched. An agent that does not run has no known launcher, so the setting decides.

`assistant awareness` joins what an assistant checks regularly (`src/assistant/awareness.ts`): the account limits that near their end, from the readings of `code quota`, and the messages. A failed quota reading never hides the messages.

## Limits

- **A sandbox.** `message check` writes the store. A session whose sandbox forbids that write cannot read its messages. Nothing detects it beforehand: the command fails. Its error tells the session to run it outside the sandbox when its harness allows it, and to stop checking otherwise. Only a refused write gets this order: a lock passes, and the next check tries again.
- **Late or never.** A session reads at its next check. One that runs a long command, forgets, or was resumed without awareness reads late or never. The expiry and the message watch tell the sender. `dispatcher status` counts the messages that the assistant of an ended run left unread, and its dispatcher resumes it to read them, unless all of them [already waited when the run started](dispatcher-supervisor.md).
- **A check cut short.** A check killed while it prints leaves its messages read, and no command prints them again. So does a failed output when the store refuses to take the mark back. The sender sees them as read.
- **No interruption.** Nothing pushes a message into a running agent, and nothing wakes an idle session outside a discussion or a watched message.
- **A malicious session.** Nothing answers it: see [The Source](#the-source).
