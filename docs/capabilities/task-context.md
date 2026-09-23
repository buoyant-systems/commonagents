---
id: task-context
sidebar_position: 1
title: Task Context
description: Task lifecycle states, termination conditions, and the task context object available to CEL expressions.
---

# Task Context

## Task Lifecycle

A task is a stateful, persistent conversation session. It does not terminate when the agent responds — instead it returns to an **idle** phase and waits for further input.

### Phases

A task's `status.phase` is one of:

| Phase | Meaning |
|---|---|
| `idle` | Between turns, waiting for the next input message. |
| `processing` | Mid-turn — actively executing, or yielded on one or more asynchronous operations. |
| `terminal` | Finished permanently. `status.terminal_reason` is set and the task MUST NOT be mutated further. |

An `idle` task may accept new input. Exactly how long a runtime keeps an idle task open before completing it is implementation-defined — a runtime may keep it open indefinitely or enforce an inactivity lifespan.

### Termination

When `phase` is `terminal`, `status.terminal_reason` explains why. It is one of:

| `terminal_reason` | Meaning |
|---|---|
| `completed` | The task was finished by an explicit, positive action — never as a side effect of ordinary processing. A task that has simply delivered its output goes `idle`, not `terminal`. |
| `errored` | The task halted on an unrecoverable error — an unreachable endpoint, an invalid configuration, or, where the implementation ends a task at a resource limit rather than holding it, an exhausted limit. A runtime records error detail internally; how much of it is exposed, and to whom, is implementation-defined. |
| `restricted` | The task was permanently locked by a middleware step's `on_error: lock_task`. |
| `abandoned` | The task was waiting for something only a person could supply — an approval, an authorisation, a credential, more budget — and nobody supplied it before the task's idle lifespan elapsed. Neither a failure of the work nor a completion of it: nothing went wrong, and nothing was finished. |

`terminal_reason` MUST be `null` for any non-terminal task.

Operational errors — HTTP failures, individual tool-level errors — are reported back to the LLM as capability results and do **not** terminate the task.

## Context Object

The **task context** is the subset of a running task's state that is available to CEL expressions in middleware assertions, guardrails, agent prompt interpolation, capability bindings, and CEL tool expressions. It is exposed as the `context` variable (aliased as `c`).

## Structure

```yaml
context:
  agent:
    name: str              # The agent processing this task
    started_at: str        # UTC ISO 8601 task creation timestamp

  user:
    id: str                # Implementation-specific user identifier
    email: str | None      # User email, if available

  llm:
    model: str             # Resolved model string, e.g. "gemini/gemini-2.5-flash"
    tokens:
      total: int
      prompt: int
      completion: int

  _history:
    turns: list[str]       # Ordered list of turn types: "input", "llm", "capability"
    turn_count: int

  input: list[Message]     # Conversational inputs, each whole: its TaskIO under `data`
  output: list[Message]    # Agent outputs so far, each whole: its TaskIO under `data`

  capabilities:
    _meta:
      invocations: list[str]    # Ordered function names, one per invocation
      count: int
      delegation_count: int     # Calls to a delegation's `send`
    <function>:                 # Keyed by function name (see below)
      count_total: int
      count_successful: int
      count_errored: int
      count_restricted: int
      timestamps: list[str]
      inputs: list[object]
      outputs: list[object]
      successful: list[bool]
      errored: list[bool]
      restricted: list[bool]
      task_ids: list[str] | None  # Present on a delegation's `send` only

  middleware:
    <function>:                 # Keyed as capabilities is
      transforms: list[object]  # One per invocation a transform replaced
      answers: list[object]     # One per call answered early
```

`count_total` counts every invocation whatever became of it, and the three outcome counts partition it. A capability's record exists because the agent DECLARES the capability, so it reads as zeroes from the first turn: "has this ever succeeded" is `count_successful > 0`, never presence.

`middleware` records what middleware PRODUCED, separately from what capabilities DID — see [Middleware](./middleware.md#what-middleware-produces).

## Messages

`input` and `output` are lists of [messages](./task-io.md#messages), each one whole: its [TaskIO](./task-io.md) under `data` — `message`, `attachments` and the agent's `parameters` on an input; `message` and the agent's `exposes` on an output — beside its own `received_at`, `committed_at` and `error`.

Each input carries its own snapshot of `message` and parameter values. CEL bindings reference them via:

```cel
context.input[0].data.ticket_id
context.input[0].data.project_name
```

## Capability Keys

Capabilities are keyed by their **name** — what an agent's author writes to reach one, here and in a middleware call. Every capability is an action of a resource: a tool's actions are the ones it declares, and a delegation's are the two every sub-agent offers, `send` and `describe` (see [Agent](../resources/agent.md#sub-agent-delegation)). A name is the resource, an optional qualifier, and the action, joined with dots:

| | name | depth |
|---|---|---|
| Tool, no qualifier | `github_file.read_chunk` | 2 |
| Tool, with qualifier | `qualifier.github_file.read_chunk` | 3 |
| Delegation, no qualifier | `research_agent.send`, `research_agent.describe` | 2 |
| Delegation, with qualifier | `qualifier.research_agent.send` | 3 |

**A name does not say which kind it names.** Which kind a capability is was settled when its key was resolved — a bare key names a tool where one exists and an agent otherwise, and an `agent://` key always names an agent — and the name follows from what it resolved to. Depth says only whether a qualifier is written. An agent may hold both keys of one name, which is how it references a tool and an agent that share it.

**`agent://` may always be written on a delegation's name**, and is required where a tool the agent references holds the delegation's node: beside a tool `fetcher`, the agent of that name is `agent://fetcher.send`. Where no tool holds the node, the bare name and the scheme are two spellings of one delegation. Capabilities share a node only where they are actions of one resource.

Two capabilities of one agent MUST NOT share a name, and one's name MUST NOT continue another's, since a record's fields are what lie beneath its name.

### Reading a record

This object is **nested on the name**: `context.capabilities.github_file.read_chunk.outputs`, `context.capabilities.research_agent.send.task_ids`. The nesting is the name, so an author who can write a capability can read its record.

A delegation named with `agent://` is read by its node as a key: `context.capabilities["agent://fetcher"].send.task_ids`. Every delegation is readable that way, whether or not its name requires the scheme; both spellings reach one record.

A record's arrays are in invocation order and aligned: index 0 is the first invocation, and the last element is the latest.

What the LLM writes to CALL a capability is derived from this name and may be shorter — see [CEL reference](../reference/cel.md). An author is never shown that spelling.

## Accessing Context in CEL

### Shorthand aliases

```cel
c          # alias for context
c.cap      # alias for context.capabilities
i          # alias for input  (middleware only)
o          # alias for output (after-middleware only)
```

### Common patterns

```cel
# User identity
context.user.id
context.user.email

# Agent input parameters
context.input[0].data.ticket_id
context.input[0].data.repo_name

# When the first input arrived
context.input[0].received_at

# First output message text
context.output[0].data.message

# Whether a capability succeeded at least once
context.capabilities.github_file.read_chunk.count_successful > 0

# Output from the first invocation of a capability
context.capabilities.zendesk.fetch_ticket.outputs[0]

# Output from the latest invocation
c.cap.zendesk.fetch_ticket.outputs.last()

# Total token usage
context.llm.tokens.total

# Number of turns
context.llm.tokens.total > 5000 && context._history.turn_count > 8
```

## Available Scopes

The `context` variable is available in:

| Scope | Variables |
|---|---|
| Middleware `before` steps | `context`, `input`, `now` |
| Middleware `after` steps | `context`, `input`, `output`, `now` |
| Guardrail `before` steps | `context`, `input`, `now` |
| Guardrail `after` steps | `context`, `output`, `now` |
| Agent `bindings` | `context` |
| CEL tool `expression` | `context`, `input`, `now`, `mount.attach()`, `mount.stat()`, `mount.write()`, `mount.copy()`, `mount.list()` |
| Agent prompt interpolation | `context` |
| LLM capability script | `<capability>()`, `file()` — no `context` access |

See [CEL Reference](../reference/cel.md) for the full list of available functions and macros.
