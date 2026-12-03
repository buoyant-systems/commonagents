---
id: events
sidebar_position: 4
title: Events
description: How agents subscribe to inbound tool events and how the action allow list scopes event delivery.
---

# Events

Events are inbound signals from external platforms that give a running task a new input. They are the inbound counterpart to actions: where actions are outbound calls the LLM initiates, events are things that happen in the world that the agent needs to respond to.

When a tool declares events, an agent subscribes to them by listing the tool as a capability. The same capability declaration that exposes the tool's actions also subscribes to its events — no additional configuration is required.

## How Events Are Subscribed

When an agent's `capabilities` block references a tool, the agent's tasks are subscribed to every event declared in that tool's `events` list that the capability's `include` admits. The event's `receive` filter, together with the [action allow list](#the-action-allow-list), decides which inbound events reach a task.

```yaml
# Offers every github_pr action and subscribes the task to its events
capabilities:
  github_pr:
    bindings:
      owner: "example-org"
      repo:  "agent-mesh"
```

Once the model has called one of `github_pr`'s actions, the task receives its events for `example-org/agent-mesh`.

## What an Event Delivers

An event that passes its filter is delivered to the task as a new input. The input carries only a `message`: no parameters and no attachments.

The `message` is the event's `message` template, rendered. The template is the whole of the input's message. It reads the event body through `{event.payload.*}` and nothing else. An event whose `message` renders empty delivers nothing.

```yaml
events:
  - name: comment
    description: "A comment was posted on a pull request"
    message: "{event.payload.comment.user.login} commented on PR #{event.payload.issue.number}: {event.payload.comment.body}"
    receive:
      webhook:
        filter: "event.payload.action == 'created'"
```

An event input is an ordinary input. It passes through the agent's input guardrails, and a guardrail may answer, refuse or let it through. A refused event input is recorded on the task with a denial output, as any refused input is ([Middleware](./middleware.md#denial)). Capability middleware does not run on events. Running capability middleware on event activations is a [proposal](../proposed.md#events-through-capability-middleware), not part of this version.

## The Action Allow List

Event routing is scoped by the **action allow list**, kept per tool and per task and keyed by parameter name. The task's calls of the tool's actions add their string arguments to it. A parameter with an agent [binding](./bindings.md#how-bindings-scope-events) has its entry sealed to the bound value on the model's first call to one of the tool's actions, and calls do not add to it. An event's `receive` filter reads `parameters.X` as the list of values in `X`'s entry and tests membership, as in `event.payload.repository.name in parameters.repo`. An event whose filter is false or fails to evaluate is discarded, and it is not replayed when the list later grows. [Action Allow List](../reference/parameters.md#action-allow-list) defines the full rules.

## Using `include` to Filter Events

The `include` list on a capability filters both actions and events by name. Any name not in the list is excluded:

```yaml
capabilities:
  github_pr:
    bindings:
      owner: "example-org"
      repo:  "agent-mesh"
    include: [create_pr, comment]   # list_prs and the review event excluded
```

If `include` is absent, all actions and all events from the tool are active. An empty `include` excludes them all.

## Activation

An event reaches only tasks that already exist and hold a subscription for it. It reaches any non-terminal task: an `idle` task processes it as its next input, and a `processing` task queues it without interrupting the turn in flight ([Task Lifecycle](./task-lifecycle.md#input)).

Events never create a task. Creating a task from an event is a [proposal](../proposed.md#trigger), not part of this version.

An implementation MAY discard a delivery identical to one it routed recently.

## Subscription Lifecycle

A subscription's lifetime is the task's lifetime — there is no separate expiry to configure.

A task registers its subscriptions when the runtime first receives its first input, and they are restored whenever the task is reloaded. A task never given its first input registers nothing. A subscription is removed only when:

- the task reaches a terminal phase; or
- the task is deleted.

An idle task keeps receiving events until it ends. Interrupting a task does not remove its subscriptions: the task returns to idle, where event inputs remain live. A runtime bounds a subscription's lifetime through the task lifecycle, for example an [idle lifespan](./task-lifecycle.md#idle-lifespan), never through per-subscription timers.

To unsubscribe a task, end it.

## Receive Mechanisms

`webhook` is the one receive mechanism defined by this version. The external platform POSTs events to an endpoint the implementation exposes, addressed by the tool and the event. `subscription` and `poll` are reserved: each accepts only a `filter`, and their full design is a [proposal](../proposed.md#subscription-and-poll).

### Webhook Signature Verification

A `webhook` MAY declare a `secret`, and a delivery whose signature does not verify against it is discarded. [Tool: Events](../resources/tool.md#events) defines the secret and the signature check.

## Full Example: Autonomous Code Review Agent

```yaml
kind: "commonagents.info/v1/agent"
name: "coder_agent"
description: "An autonomous software engineer that responds to PR feedback."
prompt: |
  You are a software engineer. Open PRs, push code, and address
  review feedback by pushing new commits.

capabilities:
  github_file:
    bindings:
      owner: "example-org"
      repo:  "agent-mesh"

  github_pr:
    bindings:
      owner: "example-org"
      repo:  "agent-mesh"
    include: [create_pr, comment, review]
    before:
      - assert: "context.capabilities.github_pr.create_pr.count_successful < 10"
        condition: 'action == "create_pr"'
        deny_message: "This task has already opened 10 pull requests."

guardrails:
  before:
    - assert: "size(input.message) > 0"
      deny_message: "Input cannot be empty."
```

When the model first calls one of `github_pr`'s actions, the allow list entries for `owner` and `repo` are sealed to their bound values. From then on, `comment` and `review` events for `example-org/agent-mesh` reach the task as new inputs and pass through its input guardrail. `include` leaves out `list_prs`. The `before` step applies to calls of `create_pr`, never to events.
