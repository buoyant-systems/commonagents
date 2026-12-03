---
id: task-lifecycle
sidebar_position: 0
title: Task Lifecycle
description: How a task is created, processes input, holds, is interrupted and ends, and the rules for the conversation record the model reads.
---

# Task Lifecycle

A task is a stateful, persistent conversation session. It does not terminate when the agent responds. It returns to an **idle** phase and waits for further input.

## Phases

A task's `status.phase` is one of:

| Phase | Meaning |
|---|---|
| `idle` | Between turns, waiting for the next input. |
| `processing` | Mid-turn: actively executing, or holding until something it needs arrives (see [Holds](#holds)). |
| `terminal` | Finished permanently. `status.terminal_reason` is set and the task MUST NOT be mutated further. |

An `idle` task accepts new input. A `processing` task accepts it too, and queues it (see [Input](#input)).

## Creation

Creating a task and giving it its first input are **one act**, made in one request. An implementation MUST NOT leave a task created without its first input: such a task never runs, and registers none of the event subscriptions its capabilities declare.

1. The first input is the only one that carries the agent's parameters (see [TaskIO](./task-io.md)). It MAY be empty where the agent gives `message` a default and requires no other parameter.
2. The runtime resolves the agent and every capability it references when the task is created, and the task runs that content for its whole life. The one exception is a delegation key with no version suffix, whose `send` creates its child on the sub-agent's current definition (see [Concepts](../concepts.md#pinning-a-version)).
3. An implementation MAY accept files staged before the task exists, so that a first input can hand them over (see [Content](./content.md#staging)).

## Input

Input MAY be sent at any time before the task is terminal. A runtime MUST accept input that arrives while the task is `processing`, and MUST queue it without interrupting the turn in flight. A queued input is committed to the conversation when the runtime next calls the model. [TaskIO](./task-io.md#the-conversation) defines how arrival and commit are recorded.

Input to a `terminal` task MUST be rejected with an error. Where the implementation supports [forking](#fork), the error SHOULD say that continuing the conversation means forking the task.

Before an input is committed, the agent's input guardrails run on it. They may let it through, answer it in the model's place, refuse it, or end the task (see [Middleware](./middleware.md)). An input answered early or refused is recorded on the task but never added to the conversation the model reads.

## Holds

A `processing` task may **hold**: it stops and waits for something before it continues. A task can hold on several things at once. The kinds of hold are:

| Hold | Ended by |
|---|---|
| A [`review()`](../reference/cel.md#reviewreviewer-str) step awaiting a decision | The reviewer |
| A user's authorisation of a provider, as themselves | The task's responsible user |
| Consent to a connection the task reached for | An authorised user |
| A credential no one has configured | Whoever configures credentials |
| A limit the agent set, now reached | A user extending the limit |
| A model call, a capability call, or a reply from an [awaited task](./awaited-tasks.md) | The work completing |
| Capacity: a model provider or runtime that is busy | Time |
| A timer the agent set with `wait()` | Time |

1. A runtime MUST NOT continue a task past a limit. It holds the task: the task stops where the next generation or capability call would start, stays `processing`, and resumes when the limit is extended. An implementation SHOULD let an authorised user extend the limit for that task (see [Agent](../resources/agent.md#limits)).
2. Holds that only a person can end are the ones that can make a task `abandoned` (see [Idle lifespan](#idle-lifespan)).
3. Which holds a consumer is told about is defined in [Task Status](./task-status.md#task-notifications). Every other hold is visible only as `phase: processing`.

## Interrupt

An implementation MUST provide a way to interrupt a task. Interrupting a task MUST:

1. cancel its work in flight, including model calls and capability calls it is waiting for;
2. answer each capability call of the interrupted turn, as described below;
3. return the task to `idle`, with its conversation intact.

Each call is answered by how far it got:

| The call | Its answer |
|---|---|
| Completed, and any processing of its result finished | Its result |
| Was running | An error saying it was interrupted and may have already run |
| Never started, for example because it was waiting for consent, a sign-in or capacity | An error saying it was interrupted before it started, and nothing ran |
| Ran, but processing of its result had not finished | An error saying it ran, and its result was not released |
| Was waiting on another task | An error saying so, and that the other task still exists |

The runtime MUST NOT release the result of a call whose processing had not finished, because that processing may change it. An interrupt MUST NOT start a capability call. When the model asked for several calls at once, the calls that completed keep their results.

Input queued before the interrupt is still processed. Interrupting does not remove the task's event subscriptions. An implementation MAY also interrupt the tasks the interrupted task's calls were awaiting. Who may interrupt a task is implementation-defined.

## Termination

When `phase` is `terminal`, `status.terminal_reason` explains why. It is one of:

| `terminal_reason` | Meaning |
|---|---|
| `completed` | The task was finished by an explicit, positive action — never as a side effect of ordinary processing. A task that has delivered its output goes `idle`, not `terminal`. |
| `errored` | The task halted on an unrecoverable error. |
| `restricted` | The task was locked by `on_error: lock`. |
| `abandoned` | The task was holding for something only a person could give, and its idle lifespan elapsed. Nothing went wrong, and nothing was finished. |

`terminal_reason` MUST be `null` for any non-terminal task.

### `completed`

A task is completed in one of three ways:

1. a user with authority over the task asks for it to be completed;
2. its [idle lifespan](#idle-lifespan) elapses while it is `idle`;
3. the implementation completes it as part of an administrative action outside this specification.

Completing a task MUST cancel its work in flight and remove its event subscriptions. A request to complete a task that is already terminal MUST be rejected. Completing a task does not complete the tasks it awaited.

### `errored`

A task ends `errored` when it **fails its turn**, or when the runtime cannot continue it. A task fails its turn when:

- the model call fails, or returns no answer;
- a capability call meets an infrastructure error (see [Tool Runtimes](../resources/tool-runtimes.md));
- the model makes no progress, for example after several consecutive calls it could not run;
- the conversation no longer fits the model's context window.

A task also ends `errored` when its state cannot be read, and when its idle lifespan elapses while it is processing and not holding for a person.

Operational errors — an HTTP failure, a tool that answers with an error — are capability Failures, not turn failures. They go where the capability's `on_error` sends them, to the model by default, and do not end the task.

A runtime records error detail internally. How much of it is exposed, and to whom, is implementation-defined. Error detail MUST NOT reach a task that awaited this one (see [Awaiting a Task](./awaited-tasks.md)).

With `guardrails.on_error: after`, a task that fails its turn runs `guardrails.after` on the failure first. What that list produces is committed as the task's output, without `error`, before the task ends `errored` (see [Middleware](./middleware.md#a-failed-task)). With `guardrails.on_error: lock`, the task ends `restricted` instead.

### `restricted`

A task ends `restricted` when an error reaches `on_error: lock`: on a middleware or guardrail step, on a capability, or on `guardrails` for a failed turn.

### `abandoned`

A task ends `abandoned` only through its idle lifespan, while it holds for something only a person can give: a review, an authorisation, consent to a connection, a credential, or an extension of a limit. A user who completes a held task has made an explicit decision, and the task ends `completed`.

### On every termination

When a task ends, the runtime MUST cancel its work in flight, remove its event subscriptions, and reply to every caller still awaiting it with its terminal reason (see [Awaiting a Task](./awaited-tasks.md)).

## Idle lifespan

An implementation MAY bound how long a task may go **without a status change**. The bound is measured from the task's last status change, not from when it went idle. A task holding for a person has stopped changing, so its window is measured from when it began to hold.

When a task's lifespan elapses, the runtime ends it. The terminal reason depends on what the task was doing:

| The task was | `terminal_reason` |
|---|---|
| `idle` | `completed` |
| Holding for something only a person can give | `abandoned` |
| Anything else — processing work that never returned | `errored` |

`status.idle_expires_at` reports when this will happen (see [Task Status](./task-status.md)). Each task's lifespan is its own: tasks it awaits, and tasks that await it, do not move it.

## Fork

An implementation MAY let a user create a new task from an existing one. A fork is the only way to continue the conversation of a terminal task, and it MAY be made from a task in any phase. The source task is not changed.

A fork is a new task. It resolves the agent's current definitions, and starts with no capability records and no event subscriptions. It carries the source's conversation in one of two ways:

1. **As a conversation:** the source's turns are copied as they are. This is allowed only where the fork runs the same agent as the source.
2. **As a message:** the source's conversation becomes a transcript in the fork's first input, which passes through the fork's input guardrails like any other input.

## Idempotent requests

An implementation MAY let a request that creates a task, or gives one input, carry an **idempotency key**. A repeated keyed request has the effect of the first and no other, so a client can retry safely after losing a response.

1. A key is an opaque string. An implementation MAY bound its length, for example to 255 characters.
2. A key belongs to the user who sent it. Two users never share a key.
3. A repeated keyed creation MUST answer with the same task, and MUST NOT create a second one. A task's id MAY be derived from the user and the key.
4. A repeated keyed input MUST NOT be processed twice. An implementation MAY remember a bounded number of keys per task, for example the last 64.

## The conversation record

The runtime keeps a record of the conversation, and builds every request to the model from it. These rules keep each request consistent with the last:

1. **The record is append-only.** A message, once appended, MUST NOT be rewritten or removed. The one mark it may gain is that an output guardrail withheld it. A withheld response keeps its place as the record of what the model said, and every later request carries the guardrail's message in its place.
2. **A request is a rendering of the record.** The same record SHOULD render to the same request every time, so that each request extends the previous one. The record SHOULD NOT be any one model provider's request format.
3. **A request asks for the model's next turn.** The runtime MUST send a request only when the record ends on an input or a capability result, and every capability call the model made has its result. An interrupt therefore answers each call it cancelled, and a fork answers any call the source had not.
