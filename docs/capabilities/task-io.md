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

1. `message` is **prose**: what a person or a model wrote, and nothing else. It is present on every TaskIO, and MAY be empty. An implementation MUST refuse a `message` of any other shape.
2. An input MUST carry a `message` unless the agent declares a default `message`, the input hands over at least one file in `attachments`, or the task is a fork, whose conversation holds the instruction. A binding of `message` supplies it like any value. An implementation MUST refuse any other input as the caller's error. The same rule applies to a `tasks.<handle>.reply` call (see [Awaiting a Task](./awaited-tasks.md#giving-a-follow-up-input)).
3. An **input**'s TaskIO carries the keys of the agent's `parameters` schema, on the task's **first input only**: required parameters are always present, and optional ones are present if provided. A follow-up input carries `message` and `attachments` and nothing else, and an implementation MUST refuse one carrying any other key. Task input meets the same type and constraint checks as any parameter (see [Parameter Pipeline](../reference/parameters.md)).
4. An input's `attachments` are file references, as the caller gave them or as the agent's default supplied them. The key is absent from an input that hands over no file, so an expression guards it with `has()`. An explicit `[]` hands over nothing and overrides the agent's default.
    - `attachments` is optional unless the agent's `parameters` names it in `required`. Then the task's first input MUST hand over at least one file, and an implementation MUST refuse a first input that does not, as the caller's error. The agent's default satisfies the requirement. Follow-up inputs and a fork's first input are not checked.
    - An agent whose `mount` is empty MUST NOT be given attachments. An attachment staged before the task existed is placed in the task's `task://` scope, so it needs `task` in the agent's mount.
    - Implementations MUST place these files in front of the model along with the message. The agent's input modalities still apply: a file whose modality the agent has not declared is named to the model with its content stated unavailable (see [Content](./content.md#history-and-file-delivery)).
5. An **output**'s TaskIO carries the keys of the agent's `exposes`. A key whose expression fails is absent from the output. An output carries no `attachments` (see [Content](./content.md#outputs-carry-no-files)).
6. `message` and `attachments` are the **well-known keys** of every TaskIO, and the only names an agent cannot use freely. A `parameters` schema MAY declare either only to give it a default, and MAY name `attachments` in `required`. `exposes` MUST NOT publish either key. An implementation MUST refuse to save an agent that breaks these rules.
7. A transport or API that carries a message MUST NOT add a key to its TaskIO.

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
2. `committed_at` MUST be the time the message entered the conversation the model reads from. For an input a guardrail refused or answered in the model's place, it is the time the guardrail did so. It is present on every message the task has taken, and absent exactly on an input that has arrived and has not yet been committed.
3. `received_at` MUST be present on every **input** message and MUST be the time the runtime took delivery of it. An output has no `received_at`.
4. `error` is set on a message a guardrail stopped, and says why ([Middleware](./middleware.md#denial)). A caller awaiting the task receives an output carrying it as the call's error. The set of values is open, and a consumer MUST treat an unrecognised one as an error of unknown cause:
    - `denied_by_input_guardrail` — on the input a guardrail refused, which MUST NOT be shown to the model, and on the output answering it, whose message is the denial.
    - `denied_by_output_guardrail` — on an output that replaces the model's response, which a guardrail withheld.

    A guardrail step's error sent to the caller (`on_error: caller`) is reported as that guardrail's denial, with the same value. An output that `guardrails.after` wrote for a failed task carries no `error` ([Middleware](./middleware.md#a-failed-task)).
5. An implementation MAY add fields of its own beside the ones above. For example, an input MAY record a `reply_address` naming the call that awaits its reply. An extension MUST NOT be placed inside the TaskIO.

## Where Messages Appear

- In the [task context](./task-context.md), as `context.input` and `context.output`. CEL expressions read entries positionally, and each entry is the whole message: `context.input[0].data.ticket_id`, `context.input[0].received_at`, `context.output[0].data.message`. What is read there is the prose, as written.
- In the **conversation** below — the messages as a task's consumers read them, polled alongside the [task status](./task-status.md).
- In a **reply** to a task that awaited this one. A reply carries an output's `message`, `exposes` and `error`, and nothing else. Which awaiting callers receive an output follows the correlation rule below: an output replies to every caller whose input it answers (see [Awaiting a Task](./awaited-tasks.md)).

## The Conversation

The conversation is exposed as a single list of the task's messages in **commit order**: the order in which the task took them.

An input has two instants, and a runtime MUST track both. It **arrives** when the runtime takes delivery of it, and it is **committed** when the runtime places it in front of the model. An input that arrives while a turn is in flight is queued without interrupting the turn (see [Task Lifecycle](./task-lifecycle.md#input)), and is committed when the runtime next calls the model. Where the model's response in flight calls a capability, the next model call is in the same turn, so the input is committed before the turn's output. Where the response answers without calling a capability, the turn ends with that output, and the input is committed after it.

Commit order is therefore not send order: an input can be listed after an output it was sent before. Every input carries `received_at`, so a consumer can also present the order in which inputs were sent. Which order to present is the consumer's decision.

1. Each entry is a message exactly as the task holds it. An input that has arrived but has not been committed is listed as the message it will commit as, without `committed_at`.
2. `committed_at` is absent exactly when the input has arrived but has not been committed. Its absence is the **read receipt**: while it is absent the model has not been shown the message, and a consumer MUST NOT infer that it has been from the message's position. An input with `error: denied_by_input_guardrail` was taken and never shown to the model, and neither was an input a guardrail answered in the model's place.
3. The list MUST be ordered by `committed_at`, followed by the inputs that have not yet been committed.
4. The ordering preserves the relative order of inputs and of outputs, but there is **no index correspondence between the two**. A turn commits every input queued at the moment it next calls the model, so one output MAY answer several inputs; and a turn whose execution is cancelled commits its input and produces no output at all. A consumer that needs to correlate a response with what prompted it MUST read `committed_at` — an output answers every input committed after the preceding output and no later than itself — and MUST NOT count by `type` or infer correlation from a message's position.
5. A conversation MAY be empty. A task has no messages until the runtime takes delivery of its first input, so an empty conversation is the normal state of a new task.
6. A `message` of only whitespace counts as present, so an input carrying one is accepted. If it hands over no file and carries no parameters, the runtime discards it when it would commit it: it never reaches the model, and it is removed from the conversation.
