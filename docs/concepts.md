---
id: concepts
sidebar_position: 3
title: Concepts
description: The core concepts of the Common Agent Specification — resources, tasks, capabilities, events, the value pipeline, middleware, and expressions.
---

# Concepts

The concepts below are the building blocks of the Common Agent Specification. Read this page before the resource reference pages — it provides the mental model that makes the field-level details make sense.

## Resources

Everything in the specification is defined as a **YAML manifest**. There are three resource types:

- **Agent** — pairs a system prompt with a set of capabilities. Defines what an agent can do, what constraints apply, and how it interacts with tools and events.
- **Tool** — declares one or more outbound actions and the execution backend that backs each one (HTTP, CEL, MCP, etc.). A tool may also declare inbound events — signals from external platforms that the agent can respond to.
- **Schedule** — creates tasks for an agent automatically on a recurring cron cadence.

A **bundle** is not a resource. It is a distribution format: one multi-document YAML file carrying agents, tools and schedules, for sharing and importing them. See [Bundle](./resources/bundle.md).

Agents and tools are the core pair. An agent *uses* tools; tools don't know about agents. The same tool can be shared across many agents.

## References and Versions

Resources refer to each other by name. Three places in a manifest name a resource:

- an agent's `capabilities` keys, which name the tools and other agents it uses;
- a schedule's `agent`;
- a [`review("agent://…")`](./reference/cel.md#reviewreviewer-str) step, which names the agent that reviews.

A resource is identified by its name. An agent and a tool may share a name; a bare reference then resolves to the tool, and the agent is referenced as `agent://{name}`.

A name is lower-case letters, digits and single underscores, starts and ends with a letter or digit, and is at most 63 characters — `[a-z0-9]+(_[a-z0-9]+)*`. The form is narrow because the name is used verbatim as the function name the LLM sees. `input` and `llm` are reserved names, because each already names part of the task context. A tool's action and event names follow the same rule.

A name or a reference MAY be written with dashes in place of underscores, and MUST be read as the same name: `weekly-report` names `weekly_report`. This is the only repair. A name that is still invalid after it — too long, upper case, two separators in a row, an `@` or a `/` — MUST be rejected. In an expression, a capability name is written in its underscore form (see [Task Context](./capabilities/task-context.md#capability-keys)).

- A tool is referenced as `{tool_name}`.
- An agent is referenced as `{agent_name}`, or equivalently as `agent://{agent_name}`. A runtime MAY additionally interpret `agent://{path}/{agent_name}` as an agent hosted elsewhere.

How a runtime scopes the resources it holds — one set visible to everything it runs, or partitions per team, per tenant or otherwise — is not part of this specification. A manifest names what it needs and nothing about where that resource lives.

### Pinning a version

Manifests are editable, and a task can run for a long time after it starts. A reference MAY therefore carry a **version** suffix, naming exact content instead of whatever happens to be current:

```yaml
capabilities:
  "github_file@9f2c4e...": "*"
```

- A **version** is the SHA-256, in lower-case hexadecimal, of the canonical serialisation of that resource's spec. It is never abbreviated.
- A version is immutable: the same version always denotes the same content. It is not ordered — two versions tell you that content differs, never which came first.
- A reference carrying no suffix means "whatever is current at the moment this reference is resolved".
- A runtime resolves references **once, when a task is created**, and runs that content for the task's whole life. The one exception is a delegation key with no version suffix: its `send` creates the child on the sub-agent's current definition, and the child then pins its own. A delegation key with a suffix pins the child to that version (see [Awaiting a Task](./capabilities/awaited-tasks.md#which-definition-the-child-runs)).

The `@` is not part of a name: names may not contain one, and a reference is a name once its suffix is removed. A runtime MAY accept other ways of addressing a version in this position, but only the SHA-256 form is portable.

## Tasks and the LLM Loop

When an agent is invoked, the runtime creates a **Task** — a stateful, persistent conversation session — together with its first input. A task does not end when the agent responds; it reaches an **idle state** and waits for further input. See [Task Lifecycle](./capabilities/task-lifecycle.md).

A **message** is one side of an exchange: an input to the task, or an output from it. Answering one input may take many **turns**, the entries of the model's conversation (see [Task Context](./capabilities/task-context.md#turns)). The model sees every turn; the caller sees only messages.

Inside a task, the runtime processes input with a continuous loop:

1. Input arrives — a user's message, an inbound event, or a caller continuing a task it awaited. A schedule starts a new task with its first input.
2. The LLM is called with the system prompt and conversation history.
3. The LLM either answers, and the task goes idle, or calls capabilities.
4. The runtime executes the calls and feeds the result back to the LLM as a new turn.
5. Steps 2–4 repeat until the LLM answers.

Input that arrives while the task is working is queued. It is committed to the conversation when the runtime next calls the LLM, and does not interrupt the work in flight.

A task can also **hold**: it stays in `processing` and waits for something before it continues. It may wait for a review, a user's authorisation, a credential, a timer, a reply from a task it awaits, or an extension of a limit its agent set. A task that reaches a limit holds until the limit is extended (see [Task Lifecycle](./capabilities/task-lifecycle.md#holds)).

## Capabilities

A **capability** is something an agent can call during a task. An agent's `capabilities` map declares two forms, each an action of a resource:

- **Tool actions** — outbound functions the LLM can invoke. The LLM sees a named, callable function regardless of whether it is backed by HTTP, a CEL expression, an MCP server, or any other runtime.
- **Delegation** — another agent exposed as a capability, with one action, `send`. It creates a child task that runs its own conversation loop and replies to the parent.

**Model capabilities** — abilities of the model itself, such as `web_search` or image generation — are declared separately, in the agent's `model_capabilities`.

A tool action MAY declare `await: task`: its call gives a task a turn, and that task's reply is the call's result. A delegation's `send` is such a call. While a task awaits another, the runtime adds `tasks.*` calls for following it up: `tasks.<handle>.reply` and `tasks.<handle>.copy_file`. See [Awaiting a Task](./capabilities/awaited-tasks.md).

**Events** are not capabilities: they are inbound signals a tool declares, and they reach a task as new input when the agent lists the tool. Capability middleware does not run on them. Event input passes through the agent's guardrails like any other input. See [Events](./capabilities/events.md) and [Tool Runtimes](./resources/tool-runtimes.md).

## The Value Pipeline

**Parameters** are the structured inputs a capability expects at invocation time. How they are provided depends on context:

- For **tool actions**, parameters are generated by the LLM when it decides to invoke the action. They can also be injected deterministically via a binding, bypassing the LLM entirely.
- For **tool events**, an event's `receive` filter reads `parameters.X` as the list of values the task has used for `X`, its [action allow list](./reference/parameters.md#action-allow-list) entry. A parameter with a binding is hidden from the LLM, and its entry is sealed to the bound value.
- For **agents**, parameters are the structured input the agent accepts with a task's first input. Two keys are well-known: `message`, the prose, and `attachments`, the files an input hands over. See [TaskIO](./capabilities/task-io.md).

**Connections** supply configuration and credentials. A tool's templates name a provider where they use it — `{connection('github').base_url}`, `{connection('github').service_auth().token}` — and the runtime decides what answers that name. Nothing about a connection is declared in a manifest, and the model never sees one. Only tool templates read a connection's values; middleware can ask for consent to one. See [Connections](./reference/parameters.md#connections).

**Bindings** are `{...}` templates, evaluated against trusted task context, that supply parameter values without LLM involvement. They are the mechanism that keeps security-critical values — user identities, account references, resource paths — out of model-generated input. See [Bindings](./capabilities/bindings.md) and [Parameter Pipeline](./reference/parameters.md).

## Middleware and Guardrails

In most systems, a **guardrail** runs a prompt or response through an LLM-based content filter: a probabilistic check with no access to what happened earlier in the conversation. Common Agents guardrails are deterministic policy steps that can read the full task context: what the user sent, what the agent has already done, which actions were invoked, and what the results were.

In Common Agents, guardrails are applied at the agent's conversational boundary — validating input from the caller and output back to the caller, across the entire conversation. Middleware is the same mechanism applied to individual capability invocations. Both support the same step types, the same context access, and the same deterministic logic. The only difference is where they are applied.

See [Middleware](./capabilities/middleware.md) for the full step specification.

## Expressions

The specification uses two expression mechanisms with a clear distinction between them.

**Template fields use `{...}` interpolation** — curly braces embed the value of an expression into the surrounding string at execution time. Tool execution fields, agent prompts, bindings, `deny_message` and an event's `message` are templates:

```yaml
url: "https://api.example.com/users/{parameters.user_id}"
headers:
  Authorization: "Bearer {connection('example').service_auth().token}"
```

**Expression fields** take a CEL expression directly as the field value, with no surrounding string. They are a step's `assert`, `transform` and `condition`, an agent's `exposes`, a CEL tool's `expression`, and an event's `receive` filter. The entire field is evaluated as logic:

```yaml
assert: "context.capabilities.zendesk.fetch_ticket.count_successful > 0"
```

The difference is in the field type. Template fields use `{...}` to embed a value into a string, and a value with no `{...}` is a literal. Expression fields are pure CEL. See [CEL Reference](./reference/cel.md).
