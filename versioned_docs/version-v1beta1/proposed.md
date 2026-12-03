---
id: proposed
title: Proposed
description: Designs that are not part of the current specification.
---

# Proposed

:::note[Non-normative]
This page collects designs that are not part of `commonagents.info/v1`. Nothing on it is required of a conforming implementation, and any of it may change before it is adopted.
:::

## Trigger


A Trigger is a persistent resource that creates a new task for an agent when an inbound event matches its conditions. A [Schedule](./resources/schedule.md) starts a task on a time cadence; a Trigger starts one on an external signal.

```yaml
kind: "commonagents.info/v1/trigger"
name: str

agent: str
owner: str

source:
  type: str
  before: list[MiddlewareStep] | None

inputs: object | None    # the first input: message, attachments and parameters

enabled: bool
```

### Fields

1. **`kind`** — MUST be `commonagents.info/v1/trigger`.
2. **`name`** — Identifies the trigger.
3. **`agent`** — The agent a new task is created for when the trigger fires.
4. **`owner`** — The user every task the trigger creates runs as. Credentials that act as the user resolve against the owner, never against the event's sender.
5. **`source.type`** — The kind of event source the trigger listens to, for example `github`, `email` or `slack`. Which source types exist is implementation-defined.
6. **`source.before`** — Assert steps evaluated against the incoming event. If any step fails, no task is created. The steps read the event body as `event.payload.*`.
7. **`inputs`** — The new task's first input, as on a [Schedule](./resources/schedule.md): `message`, `attachments` and the agent's parameters. `message` MAY interpolate `{event.payload.*}`. The input meets the same checks as any task creation.
8. **`enabled`** — When `true`, the trigger creates tasks. When `false`, it creates none.

A trigger has no status. It has no cadence, so there is no next run to report. What it has done — when it fired and which tasks it created — is execution history, and how an implementation records that is outside this specification.

### Trigger and event subscription

| | Trigger | Event subscription |
|---|---|---|
| Effect | Creates a new task | Gives an existing task a new input |
| Declared in | A Trigger manifest | A tool event and an agent capability |
| Runs as | The trigger's `owner` | The task's existing owner |
| Filtering | `source.before` asserts | The event's `receive` filter and the action allow list |

Use a Trigger when an event should start a new conversation. Use a tool event when an event should continue an existing one.

A task created by a Trigger runs as `owner`. The event's sender may appear in the message through `{event.payload.*}`, but it never decides who the task acts as.

### Examples

An inbound support email:

```yaml
kind: "commonagents.info/v1/trigger"
name: "inbound_email"
agent: "support_agent"
owner: "alice@example.com"

source:
  type: email
  before:
    - assert: "!has(event.payload.headers.in_reply_to)"
    - assert: "event.payload.to.contains('support@example.com')"

inputs:
  message: >
    New support email from {event.payload.from}:
    Subject: {event.payload.subject}

    {event.payload.body_text}

enabled: true
```

A new issue in a public repository:

```yaml
kind: "commonagents.info/v1/trigger"
name: "new_github_issue"
agent: "triage_agent"
owner: "bot@example.com"

source:
  type: github
  before:
    - assert: "event.payload.action == 'opened'"
    - assert: "event.payload.repository.owner.login == 'example-org'"
    - assert: "event.payload.repository.private == false"

inputs:
  message: >
    New issue #{event.payload.issue.number} in {event.payload.repository.name}:
    {event.payload.issue.title}

    {event.payload.issue.body}

enabled: true
```

## Events through capability middleware

In v1, an event arrives as a new task input and passes through the agent's guardrails only.

Under this proposal, a capability's middleware also runs for the events its tool delivers, not only for the model's calls to its actions.

### `before` on an event

A capability's `before` and `before_first` lists run when one of its tool's events arrives, before the event becomes an input. While an event is being handled, the CEL scope has an `event` variable holding the event, with the raw payload at `event.payload`. While an action is being called, `event` is not in scope.

A step that applies only to events tests for the variable:

```yaml
capabilities:
  github_pr:
    bindings:
      owner: acme
      repo: website
    before:
      - assert: "context.capabilities.github_pr.create_pr.count_successful < 10"
        deny_message: "Pull request limit reached for this task."
      - assert: "!has(event) || event.payload.comment.user.login != 'dependabot[bot]'"
        deny_message: "Ignoring bot comments."
```

`!has(event) || <condition>` is `true` for an action call, so the action is unaffected. For an event it evaluates `<condition>` against the event.

A denial discards the event, and nothing is committed to the task. A step error sent to `model` or `after` also discards the event.

### `after` on an event

A capability's `after` list runs once the event has been formatted into an input, before that input is committed. This proposal adds the event's parameters to that input beside its `message`; a v1 event input carries only `message`. In this position `output` is that input. A transform replaces it, and its value is the whole input, so it names every field to keep:

```yaml
capabilities:
  github_pr:
    after:
      - transform: >-
          has(event)
            ? {'message': '[ACTION REQUIRED] ' + output.message,
               'pr_number': output.pr_number}
            : output
```

### Activation modes

With Triggers, an event can reach an agent in two ways:

| Mode | Declared by | Effect |
|---|---|---|
| Warm resume | A tool event and an agent capability | Gives an existing task a new input |
| Cold start | A [Trigger](#trigger) | Creates a new task for the agent |

A tool event only reaches tasks that already exist. A Trigger reads the raw event and does not consult any task's action allow list.

## openapi runtime

In v1, a tool declares each of its actions itself.

Under this proposal, an `openapi` runtime derives a tool's actions from an OpenAPI 3.x document. The runtime fetches the document and builds each action's parameters and request from the document's operations.

An action names the document in its `execute` block:

```yaml
execute:
  openapi:
    url: str   # URL of an OpenAPI 3.x document
```

A tool MAY instead declare the document once, in a top-level `openapi` block that its actions share:

```yaml
openapi:
  url: str
```

The runtime MUST derive each action's parameters from the matching operation's definition. Interpolation does not apply to `url`.

One question is open. A list of actions read from a document at run time can change between two loads of the same tool, while a task's capabilities are fixed when the task is created. A version of this proposal would need to say when the document is read and how the actions it yields are pinned.

## MCP stdio and SSE transports

In v1, the `mcp` runtime reaches a server over Streamable HTTP only, through `mcp.url`.

Under this proposal, the top-level `mcp` block also selects a transport, and two more are available:

```yaml
mcp:
  transport: "streamable_http" | "stdio" | "sse"
  command: str | None          # stdio: the program to start
  args: list[str] | None       # stdio: its arguments
  env: dict[str, str] | None   # stdio: its environment
  url: str | None              # streamable_http and sse: the server's endpoint
```

- **stdio** starts the server as a local process and speaks MCP over its standard input and output. `command`, `args` and `env` describe the process. An implementation offering it needs a sandbox to run third-party programs in.
- **sse** is the older HTTP+SSE transport, in which the server holds one event stream open for the whole session. A task that resumes on another node cannot keep that stream, so an implementation offering it would need to pin a session to one node or re-open it on resume.

`lifespan` would apply to a stdio process and to an SSE stream as it applies to a session: the process or stream is held for the span it names and released when the span ends.

## Event timeouts

In v1, a task's event subscriptions last as long as the task.

Under this proposal, an event declares how long a task stays subscribed to it:

```yaml
events:
  - name: str
    timeout: str | None       # duration string, e.g. "24h"
    max_timeout: str | None   # duration string, e.g. "168h"
```

- **`timeout`** — the default subscription duration: how long a task stays subscribed after its last activity. When it expires, the subscription is removed. The task is not deleted or errored. With no `timeout`, the event has no default duration.
- **`max_timeout`** — the hard maximum. A duration an agent asks for is clamped to it. With no `max_timeout`, there is no cap. When both are set, `max_timeout` MUST be at least `timeout`. A runtime MAY also enforce a maximum of its own.

An agent MAY override the default for one capability with a `timeout` field on that capability. The override is clamped to the event's `max_timeout`.

```yaml
# Tool
events:
  - name: comment
    timeout: "72h"
    max_timeout: "168h"
    message: "{event.payload.comment.user.login} commented: {event.payload.comment.body}"
    receive:
      webhook:
        filter: "event.payload.repository.name in parameters.repo"

# Agent
capabilities:
  github_pr:
    timeout: "48h"
```

## Subscription and poll

In v1, `subscription` and `poll` are reserved receive types that accept only `filter`, and no runtime delivers events through them.

### `subscription`

Under this proposal, the runtime registers a push channel with the external platform. Channels are usually time-limited and must be renewed. `subscribe` establishes the channel and `unsubscribe` releases it, in the way `start` and `end` bracket a stateful session.

```yaml
receive:
  subscription:
    filter: str | None     # CEL routing filter
    subscribe:             # the request that registers the channel
      method: str
      url: str             # MUST NOT contain a query
      query: dict[str, str] | None
      headers: dict[str, str] | None
      json: object | None  # mutually exclusive with body
      body: str | None
    unsubscribe:           # the request that removes the channel
      method: str
      url: str
      query: dict[str, str] | None
      headers: dict[str, str] | None
      json: object | None
      body: str | None
```

These interpolation roots are available in `subscribe` and `unsubscribe`:

| Root | Description |
|---|---|
| `{parameters.*}` | Root tool parameters, from agent bindings |
| `{connection('<provider>').service_auth().token}` | A credential for the deployment's machine identity; `.user_auth()` for the acting user's. See [Connections](./reference/parameters.md#connections) |
| `{runtime.api_root}` | The runtime's public API root, under which inbound webhooks are addressed |
| `{subscription.id}` | A unique subscription identifier the runtime generates |
| `{subscription.expires_at_ms}` | The subscription's expiry, in Unix milliseconds |
| `{subscribe.*}` | Fields of the `subscribe` response (in `unsubscribe` only) |

Example:

```yaml
events:
  - name: edit
    message: "Document {event.payload.document_title} was edited by {event.payload.editor_email}"
    receive:
      subscription:
        filter: "event.payload.document_id in parameters.document_id"
        subscribe:
          method: POST
          url: "https://www.googleapis.com/drive/v3/changes/watch"
          headers:
            Authorization: "Bearer {connection('google').user_auth().token}"
          json:
            id: "{subscription.id}"
            type: "web_hook"
            address: "{runtime.api_root}/events/google_docs/edit"   # the runtime's endpoint for this event
            expiration: "{subscription.expires_at_ms}"
            resourceId: "{parameters.document_id}"
        unsubscribe:
          method: POST
          url: "https://www.googleapis.com/drive/v3/channels/stop"
          headers:
            Authorization: "Bearer {connection('google').user_auth().token}"
          json:
            id: "{subscription.id}"
            resourceId: "{subscribe.resourceId}"
```

### `poll`

Under this proposal, the runtime fetches an endpoint on a schedule and detects new items. It is the fallback for platforms that do not push.

```yaml
receive:
  poll:
    filter: str | None     # CEL routing filter
    method: str
    url: str               # MUST NOT contain a query
    query: dict[str, str] | None
    headers: dict[str, str] | None
    detect: str            # CEL expression returning the list of new items
```

`detect` is evaluated against the poll response and MUST return a list. Each item in the list is one event, and becomes `event.payload` for the filter and the message. `poll.last_fetched_at` holds the time of the previous fetch, so `detect` can select items newer than it.

Example:

```yaml
events:
  - name: new_item
    message: "New feed item: {event.payload.title} — {event.payload.url}"
    receive:
      poll:
        method: GET
        url: "https://example.com/feed/{parameters.feed_id}"
        headers:
          Authorization: "Bearer {connection('example').service_auth().token}"
        detect: "response.items.filter(i, i.published_at > poll.last_fetched_at)"
```

Two questions are open for both designs: how a task's activity resets or ends a subscription (see *Event timeouts*), and how the runtime bounds a poll schedule.
