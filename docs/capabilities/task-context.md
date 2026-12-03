---
id: task-context
sidebar_position: 1
title: Task Context
description: The task context object available to CEL expressions — its fields, its capability records and how they are keyed.
---

# Task Context

A task's phases, holds and terminal reasons are defined in [Task Lifecycle](./task-lifecycle.md). This page defines the task context: the part of a task's state that expressions read.

## Context Object

The **task context** is the subset of a running task's state that is available to CEL expressions in middleware assertions, guardrails, agent prompt interpolation, capability bindings, and CEL tool expressions. It is exposed as the `context` variable (aliased as `c`).

## Structure

```yaml
context:
  agent:
    name: str              # The agent processing this task
    workspace: str         # The namespace that holds the agent
    started_at: str        # UTC ISO 8601 task creation timestamp

  user:
    id: str                # Implementation-specific user identifier
    email: str | None      # User email, if available

  llm:
    model: str             # Resolved model, written provider/model, e.g. "example/model-1"
    tokens:
      input: int           # Input tokens not read from a cache
      cache_read: int      # Input tokens read from the provider's cache
      cache_write: int     # Input tokens written to the provider's cache
      output: int          # Output tokens, excluding reasoning
      reasoning: int       # Reasoning tokens
      prompt: int          # input + cache_read + cache_write
      completion: int      # output + reasoning
      total: int           # prompt + completion

  _history:
    turns: list[str]       # Ordered turn types: "input", "llm", "capability", "invalid_capability"
    turn_count: int

  input: list[Message]     # Committed inputs, each whole: its TaskIO under `data`
  output: list[Message]    # Outputs so far, each whole: its TaskIO under `data`

  capabilities:
    _meta:
      invocations: list[str]    # Capability names, one per invocation, in order
      count: int
      delegation_count: int     # Calls to a delegation's `send`
    <name>:                     # Nested on the capability's name (see below)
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
      attached: list[list[object]]  # Per invocation: the files it put in front of the model
      task_ids: list[str] | None    # Present on a capability that awaits a task

  middleware:
    <name>:                     # Keyed as capabilities is
      transforms: list[object]  # One per invocation a transform replaced
      answers: list[object]     # One per call answered early
```

An implementation MAY expose per-request history under `llm._history`; its shape is implementation-defined.

### Turns

`_history.turns` records one entry per turn of the model's conversation. An `input` turn is a committed input, and an `llm` turn is a model response. A `capability` turn is the result of one capability script, however many capabilities it called. An `invalid_capability` turn is the result of a script that could not be run. A capability that middleware calls adds no turn, because nothing it returns reaches the model.

### Capability records

`count_total` counts every invocation whatever became of it, and the three outcome counts partition it. The arrays are in invocation order and aligned: index 0 is the first invocation, and the last element is the latest.

1. **Every capability the agent declares has a record from the first turn**, with zero counts and empty arrays. So `has()` on a capability answers "is it declared", not "has it run". To ask whether it has succeeded, read `count_successful > 0`; to ask whether it has run, read `count_total > 0`.
2. **A path naming a capability the agent does not declare MUST be refused** when the agent is saved.
3. `attached` lists, per invocation, the files that invocation put in front of the model — each as `{path, hash}`, where `hash` is the content hash read when it was attached. It is empty for an invocation that showed the model nothing.
4. `task_ids` is present on every capability whose action awaits a task — a delegation's `send` among them — and absent on every other. Each entry is the task that invocation gave a turn to, or the empty string where the call failed before it reached a task. A `tasks.<handle>.reply` call is recorded as an invocation of the capability that opened the task, with that task at its index in `task_ids` (see [Awaiting a Task](./awaited-tasks.md)).
5. `tasks.copy_file` is recorded under that name, as a capability like any other, wherever it is offered. Its output is the file it placed.
6. A model capability is recorded under its own name. For `web_search` performed by the model, each grounded response is one invocation. Its input is `{search_queries: list[str]}` and its output is `{sources: list[{uri?, grounding_uri, title}]}`. `grounding_uri` is the link the provider published, and `uri` is the page it leads to, absent where it could not be determined. An implementation MAY perform `web_search` with a tool instead, and the record is then that tool's action record at `capabilities.web_search.<action>`.

`middleware` records what middleware produced, separately from what capabilities did — see [Middleware](./middleware.md#what-middleware-produces).

## Messages

`input` and `output` are lists of [messages](./task-io.md#messages), each one whole: its [TaskIO](./task-io.md) under `data` — `message`, `attachments` and the agent's `parameters` on an input; `message` and the agent's `exposes` on an output — beside its own `received_at`, `committed_at` and `error`. `input` holds committed inputs only; an input that has arrived and not been committed is not in the context.

An agent's parameters come with a task's first input only, so expressions read them from `context.input[0]`:

```cel
context.input[0].data.ticket_id
context.input[0].data.project_name
```

## Capability Keys

Capabilities are keyed by their **name** — what an agent's author writes to reach one, here and in a middleware call. Every capability is an action of a resource: a tool's actions are the ones it declares, and a delegation's is the one every sub-agent offers, `send` (see [Agent](../resources/agent.md#sub-agent-delegation)). A name is the resource, an optional qualifier, and the action, joined with dots. A model capability is the one exception: it is named by its identifier alone.

| | name | depth |
|---|---|---|
| Tool, no qualifier | `github_file.read_chunk` | 2 |
| Tool, with qualifier | `qualifier.github_file.read_chunk` | 3 |
| Delegation, no qualifier | `research_agent.send` | 2 |
| Delegation, with qualifier | `qualifier.research_agent.send` | 3 |
| Model capability | `web_search` | 1 |

A name does not show whether it is a tool or a delegation; that was decided when its key was resolved. A bare key names a tool where one exists and an agent otherwise, and an `agent://` key always names an agent. Depth shows only whether a qualifier is written. An agent may hold both keys of one name to reference a tool and an agent that share it.

Where the agent also references a tool of the same name, the delegation's name MUST carry `agent://` (`agent://fetcher.send`). Otherwise `agent://` is optional.

1. **The action is always written**, even for a tool that declares one action.
2. **A name carries no dash.** A name is read as a CEL path, where a dash is a minus sign. A capability key MAY be written with dashes (see [Concepts](../concepts.md#references-and-versions)), but the name it yields does not carry them. A name written with a dash MUST be refused, and the refusal SHOULD give the underscored name.
3. **A version suffix does not rename a capability.** `github_file@9f2c4e...` yields the same names as `github_file`.
4. **Two capabilities of one agent MUST NOT share a name**, and one name MUST NOT be a prefix path of another (`a.b` and `a.b.c`). Two keys resolving to one resource — a key with a version suffix and one without, a qualified key and a bare one, or a bare key and an `agent://` key for the same agent — MUST be refused when the agent is saved.
5. **`tasks` is reserved** as the receiver of `tasks.<handle>.reply` and `tasks.<handle>.copy_file`. A tool action named `send`, `reply` or `copy_file` MUST be refused on a node it shares with a delegation.
6. A model capability's name MUST NOT collide with a capability key.

### Reading a record

This object is **nested on the name**: `context.capabilities.github_file.read_chunk.outputs`, `context.capabilities.research_agent.send.task_ids`.

A delegation named with `agent://` is read by its node as a key: `context.capabilities["agent://fetcher"].send.task_ids`. Every delegation is readable that way, whether or not its name requires the scheme; both spellings reach one record.

What the model writes to call a capability is derived from this name and may be shorter (see [CEL reference](../reference/cel.md)). An author is never shown that spelling.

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

# Whether a capability succeeded at least once (never has(), which means declared)
context.capabilities.github_file.read_chunk.count_successful > 0

# Output from the first invocation of a capability
context.capabilities.zendesk.fetch_ticket.outputs[0]

# Output from the latest invocation
c.cap.zendesk.fetch_ticket.outputs.last()

# Total token usage
context.llm.tokens.total

# Token use and turn count together
context.llm.tokens.total > 5000 && context._history.turn_count > 8
```

## Available Scopes

The `context` variable is available in:

| Scope | `context` |
|---|---|
| Middleware and guardrail steps: `assert`, `transform`, `condition`, `deny_message` | Yes |
| Agent `exposes` | Yes |
| Agent `bindings` | Yes, without `context.middleware` |
| Agent `prompt` interpolation | Yes |
| CEL tool `expression` | Yes |
| Other tool templates | No — `{context.*}` is refused |
| LLM capability script | No |

See [CEL Reference](../reference/cel.md) for every variable and function available in each scope.
