---
id: task-status
sidebar_position: 6
title: Task Status
description: The externally consumable status of a task — identity, phase, notifications, and the polling contract.
---

# Task Status

When a user gives an agent something to do, the runtime creates a task — a stateful, persistent conversation whose lifecycle is defined in [Task Lifecycle](./task-lifecycle.md).

The **Task Status** is the task's externally consumable contract: what a compliant runtime reports about a task, read alongside the conversation's [messages](./task-io.md#the-conversation). It is deliberately narrow — an identity, a coarse status, and the outstanding [notifications](#task-notifications) — and it is the **polling surface**: everything a consumer must be told about a task is raised through this object. A runtime is free to track whatever additional task information its implementation needs, but it MUST expose the contract defined here to be compliant with the Common Agent Specification.

## Status Object

```yaml
id: str                     # unique within the runtime, hard to guess
input_url: str              # absolute URL the task takes input at
agent: str                  # the agent processing this task
responsible_user: str
created_at: str             # UTC ISO 8601
status:
    phase: idle | processing | terminal
    terminal_reason: completed | errored | restricted | abandoned | null
    revision: str           # opaque change cursor
    notifications: list[TaskNotification]
    idle_expires_at: str | null
```

1. `id` MUST be unique within the runtime, and SHOULD be hard to guess, for example generated from a cryptographically random source. A task created with an [idempotency key](./task-lifecycle.md#idempotent-requests) MAY take an id derived from the user and the key.
2. `input_url` MUST be the absolute URL at which the task takes input. A caller continues a task at this URL, and never at an address it derives from the request that created the task.
3. `agent` MUST be the name of the agent processing this task.
4. `responsible_user` MUST be the **human** user responsible for this task: the human who created it, or — for a task created by an agent — the human responsible for that agent's task. A task has exactly one responsible user.
5. `created_at` MUST be the UTC ISO 8601 timestamp of the task's creation.
6. `status.phase` and `status.terminal_reason` follow the lifecycle defined in [Task Lifecycle](./task-lifecycle.md): an `idle` task awaits its next input, a `processing` task is busy, and `terminal_reason` MUST be `null` for any non-terminal task. A terminal task MUST NOT be mutated further.
7. `status.revision` MUST be an opaque string that changes whenever the status object or the task's [messages](./task-io.md#the-conversation) change. Consumers compare revisions only for inequality — the value carries no ordering or content semantics.
8. `status.notifications` lists the task's outstanding [notifications](#task-notifications), ordered by `since` ascending. It MUST be empty when nothing requires the responsible user.
9. `status.idle_expires_at` — when the implementation enforces an [idle lifespan](./task-lifecycle.md#idle-lifespan), this MUST be the UTC ISO 8601 time at which the task will end if its status does not change before then. It is refreshed on every status change. The task then ends `completed`, `abandoned` or `errored`, depending on what it was doing. It MUST be `null` at terminal, and when no idle lifespan applies.
10. An implementation MAY add fields of its own beside the ones above — for example `namespace`, naming where the task runs.

## Task Notifications

A **Task Notification** is an outstanding call to action for the task's **responsible user**: something only they can do before the task can proceed. Notifications are state, not an event log — a notification appears when raised, is carried on every poll while it is outstanding, and is removed when resolved.

Each notification serializes as:

```yaml
kind: user_authorisation_required | review_required
since: str                  # UTC ISO 8601 — when the notification was raised
provider: str               # user_authorisation_required only — the provider being connected
```

1. **`user_authorisation_required`** — the task holds until the responsible user authorises a provider it acts through, as themselves (for example, a delegated sign-in). The notification MUST name the `provider` being connected, and there MUST be **one per authorisation, not one per blocked operation**: a task may have several operations waiting on the same one, and they are a single call to action that granting it resolves together. How the authorisation is completed is implementation-defined.
2. **`review_required`** — a [`review(reviewer)`](../reference/cel.md#reviewreviewer-str) middleware step awaits a decision **and the reviewer is the task's responsible user**. A review addressed to anyone else is not a notification: routing it to its reviewer is the runtime's responsibility, and externally it is visible only as `phase: processing`. How the decision is made is implementation-defined.
3. Nothing else is a notification. Any other reason a task is not progressing — an internal wait, configuration the runtime lacks, capacity, a [limit](./task-lifecycle.md#holds) the task has reached — shows only as `phase: processing`, and no more detail is given.
4. Terminal outcomes and new output are deliberately not notifications: `terminal_reason` already reports the former, and a `revision` change with the [messages](./task-io.md#the-conversation) list already conveys the latter.

## Polling

1. A consumer follows a task by polling its status object. When `revision` changes, refetch the [messages](./task-io.md#the-conversation) and re-render the notifications; nothing else needs to be watched.
2. A runtime MAY additionally push change notifications to consumers. When it does, they carry this same status object — push delivery is an optimisation over polling, never a different contract.

## Interaction

1. **Input.** The responsible user continues the conversation by sending an input. [Task Lifecycle](./task-lifecycle.md#input) defines how input is accepted, queued and guarded, and [TaskIO](./task-io.md) defines what it carries.
2. Input is the only mutation this contract defines. It comes from the responsible user, from a task awaiting this one (acting as that task's responsible user), or from a subscribed event. Interrupting and completing are defined in [Task Lifecycle](./task-lifecycle.md); who may do them is implementation-defined.
3. Every request that creates a task or gives one input MUST answer with the task's status object, so the caller can follow the task it has just addressed.
4. A request that creates a task or gives one input MAY carry an [idempotency key](./task-lifecycle.md#idempotent-requests), so that a client can retry it safely.
