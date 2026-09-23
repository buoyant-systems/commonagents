---
id: task-io
sidebar_position: 2
title: TaskIO
description: The content a task's inputs and outputs carry, the messages that wrap it, and the conversation a runtime exposes.
---

# TaskIO

A task's conversation is a sequence of inputs and outputs. Each is a **message**, and what a message carries is a **TaskIO** — the content exchanged: its conversational `message`, and the structured values that accompanied it.

## Shape

A TaskIO serializes as a flat object with well-known keys plus the agent's own keys:

```yaml
message: str                 # the conversational content, as prose
attachments: list[str]       # inputs only — the files the input handed over
{key}: any                   # inputs: agent parameters · outputs: agent exposes
```

1. `message` is **prose**. It MUST be present on every TaskIO, and it is text and nothing else: what a person or a model wrote. An implementation MUST refuse any other shape.
2. An **input**'s TaskIO carries the keys of the agent's `parameters` schema: required parameters are always present; optional ones are present if provided.
3. An input's `attachments` are file references, as the caller gave them or as the agent's default supplied them, if an agent has a mount. If an agent lacks a mount, attachments MUST NOT be provided. Implementations MUST place these files in front of the model along with the message.
4. An **output**'s TaskIO carries the keys of the agent's `exposes`, every one of them always present. An output carries **no `attachments`**: a file an agent produced is in its mount, and an agent that means to present one names it in its prose or publishes its reference through `exposes`. A reader of an output resolves a reference against the task's own files ([Mount](../resources/mount.md)).
5. `message` and `attachments` are the **well-known keys** of every TaskIO, and the only names an agent cannot use freely: a `parameters` schema MAY declare either only to give it a default, and `exposes` MUST NOT publish either.
6. An arriving input is taken for what it **amounts to**, not for whether `message` was populated. An input carrying only parameters is an input — the agent reads them through `context.input[N].data` and its capabilities bind against them — and it commits with its parameters, JSON-encoded, as its content. So is an empty input to an agent whose every parameter is defaulted or bound: being called is the instruction. Only an input that resolves to no content, no parameters and nothing defaulted is discarded.

## Messages

A **message** is one side of the conversation — an input or an output: its TaskIO under `data`, beside its own record.

```yaml
type: input | output
data: TaskIO               # what the message carried
received_at: str | None    # UTC ISO 8601 — inputs only; when the input arrived
committed_at: str | None   # UTC ISO 8601 — when the task took this message
error: str | None          # why this message was not taken as usual
{extension}: any           # implementation-specific
```

1. `type` is `input` or `output`, and says which side of the conversation the message is on.
3. `committed_at` MUST be the time the message entered the conversation the model reads from — or, for an input a guardrail refused, the time it was refused. It is present on every message the task has taken, and absent exactly on an input that has arrived and has not yet been committed.
4. `received_at` MUST be present on every **input** message and MUST be the time the runtime took delivery of it. It does not apply to an output, which the runtime produces rather than receives. The two instants are recorded separately because they are not the same moment — see The Conversation below.
5. `error` is set on a message a guardrail stopped, and says why ([Middleware](./middleware.md#denial)). A caller that delegated the input receives an output carrying it as the call's error. The set of values is open, and a consumer MUST treat an unrecognised one as an error of unknown cause:
    - `denied_by_input_guardrail` — on the input a guardrail refused, which MUST NOT be shown to the model, and on the output answering it, whose message is the denial.
    - `denied_by_output_guardrail` — on an output that replaces the model's response, which a guardrail withheld.
6. An implementation MAY add fields of its own beside the ones above. An extension MUST NOT be placed inside the TaskIO, which is the agent's alone.

## Where Messages Appear

- In the [task context](./task-context.md), as `context.input` and `context.output`. CEL expressions read entries positionally, and each entry is the whole message: `context.input[0].data.ticket_id`, `context.input[0].received_at`, `context.output[0].data.message`. What is read there is the prose, as written.
- In the **conversation** below — the messages as a task's consumers read them, polled alongside the [task status](./task-status.md).

## The Conversation

The conversation is exposed as a single list of the task's messages in **commit order** — the order in which the task actually took them — exactly as a transcript of what happened reads.

An input has two distinct instants, and a runtime MUST track both. It **arrives** when the runtime takes delivery of it, and it is **committed** when the runtime places it in front of the model. For an input sent while a turn is in flight these are not the same moment and may be a whole turn apart: a runtime is not obliged to interrupt a running turn (see [Task Status, Interaction](./task-status.md#interaction)), so a queued input is committed whenever that runtime next calls the model — which, for a turn that answers without invoking a capability, is after that turn's output.

Commit order is therefore not send order, and a message can be listed after an output it was sent before. The list reports the difference rather than resolving it: every input carries `received_at`, so a consumer that wants to present the order the sender experienced has what it needs. **Which order to present is the consumer's decision.**

1. Each entry is a message exactly as the task holds it. Its instants are the message's own, so the conversation is readable from the task and a runtime MUST NOT require its event history to serve this list. An input that has arrived but has not been committed is listed as the message it will commit as, without `committed_at`.
2. `committed_at` is absent exactly when the input has arrived but has not been committed. Its absence is the **read receipt**: while it is absent the model has not been shown the message, and a consumer MUST NOT infer that it has been from the message's position. An input with `error: denied_by_input_guardrail` was taken and never shown to the model.
3. The list MUST be ordered by `committed_at`, with the inputs that have arrived but not yet been committed after it — they have no commit instant, and will commit later than everything that has one. A runtime MUST set `committed_at` on every message it commits, which is what makes ordering by instant total.
4. The ordering preserves the relative order of inputs and of outputs, but there is **no index correspondence between the two**. A turn commits every input queued at the moment it next calls the model, so one output MAY answer several inputs; and a turn whose execution is cancelled commits its input and produces no output at all. A consumer that needs to correlate a response with what prompted it MUST read `committed_at` — an output answers every input committed after the preceding output and no later than itself — and MUST NOT count by `type` or infer correlation from a message's position.
