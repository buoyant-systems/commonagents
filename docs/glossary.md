---
id: glossary
sidebar_position: 7
title: Glossary
description: Canonical definitions for terms used across the Common Agent Specification.
---

# Glossary

The following terms have specific meanings within the Common Agent Specification. These definitions describe how the terms are used in the spec itself — they are not requirements imposed on implementations.

**Action** — An outbound operation a tool exposes for the LLM to invoke. Actions are how agents interact with the world: calling APIs, reading files, running computations. Each action has exactly one execution backend and is presented to the LLM as a named, callable function.

**Action Allow List** — The parameter values a task's calls of a tool's actions have used, kept per tool and per task and keyed by parameter name. An event's `receive` filter reads it, so a task receives events only for resources it has operated on. A parameter with an agent binding has its entry **sealed** to the bound value. See [Action Allow List](./reference/parameters.md#action-allow-list).

**Agent** — A declarative YAML manifest that pairs a system prompt with a set of capabilities, an optional LLM model preference, and a built-in authorisation layer (guardrails, middleware, bindings). Agents are fully defined by static configuration — no code.

**Awaited Task** — A task that a capability call gave a turn to and whose reply is that call's result. A call awaits a task when its action declares `await: task`; a delegation's `send` is one such call. See [Awaiting a Task](./capabilities/awaited-tasks.md).

**Binding** — A `{…}` template on an agent's capability configuration that supplies a parameter value at execution time, without the model. A binding hides the parameter from the LLM-facing schema and seals its action allow list entry. Bindings make sensitive values (user IDs, account identifiers, resource paths) come from trusted task context rather than from model output. A tool can require one with [`require_binding`](./capabilities/bindings.md#require_binding).

**Bundle** — A portable, multi-document YAML file carrying agents, tools and schedules. A bundle is a distribution format, not a resource. An export carries agents and tools; an import may also carry schedules (see [Bundle](./resources/bundle.md#schedules)).

**Capability** — Something an agent can call during a task: an action of a tool or a delegation's `send`, declared in `capabilities`, or a model capability, declared in `model_capabilities`. Capability middleware applies to calls. Events are not capabilities.

**Connection** — A named provider a tool's execution templates read configuration and credentials from, written as `connection('<provider>')`. Nothing about a connection appears in a manifest, and which credential answers the name is implementation-defined. Its public value holds only non-secret fields. Credentials come from `user_auth()`, where the tool acts as the task's responsible user, or `service_auth()`, where it acts as the runtime's own machine identity. The model never sees a connection. See [Connections](./reference/parameters.md#connections).

**Delegation** — An agent exposed as a capability of another agent. Its `send` action creates a child task, which runs its own conversation loop, and awaits the child's reply. The child runs the version the delegation's key pins, or else the sub-agent's current definition. See [Agent](./resources/agent.md#sub-agent-delegation).

**Event** — An inbound signal from an external platform, declared by a tool, that gives a running task a new input. A PR comment, an email reply and a CI result are examples. An event input carries only a `message` and passes through the agent's guardrails like any other input. See [Events](./capabilities/events.md).

**Event Subscription** — The active routing state between a running task and a tool's event. When an agent lists a tool as a capability, the runtime automatically subscribes the task to the tool's events. The event's `receive` filter and the action allow list together determine which inbound payloads are delivered.

**Exposes** — The values an agent publishes on each of its outputs, beside `message`. They are CEL expressions over the task context, evaluated when the output commits; a key whose expression fails is absent from the output. See [Agent](./resources/agent.md#exposes).

**Failure** — One of the four outcomes of a capability call: the call was made and produced no result. A Failure goes where the capability's `on_error` sends it, to the model by default. See [Tool Runtimes](./resources/tool-runtimes.md).

**Follow-up Input** — Any input to a task after its first. It carries `message` and `attachments` only; an agent's parameters are given with the first input.

**Guardrail** — A deterministic policy check at the agent's conversational boundary. Unlike probabilistic LLM-based content filters, Common Agent guardrails have full access to task context — they know what the user sent, what actions were called, and what the results were. `before` guardrails gate incoming input; `after` guardrails gate outgoing responses.

**Handle** — The name a calling task uses for a task one of its calls awaited, written `{base}_{n}` — for example `analyst_1`. The model follows the task up through it: `tasks.analyst_1.reply(…)`. A handle belongs to the calling task.

**Hold** — A wait that keeps a task in `processing` until something it needs arrives: a review, a user's authorisation, a credential, a timer, a reply from an awaited task, or an extension of a limit. A task that reaches a limit holds until the limit is extended. See [Task Lifecycle](./capabilities/task-lifecycle.md#holds).

**Idle Lifespan** — An optional bound on how long a task may go without a status change. When it elapses, the runtime ends the task as `completed`, `abandoned` or `errored`, depending on what the task was doing. See [Task Lifecycle](./capabilities/task-lifecycle.md).

**Infrastructure Error** — One of the four outcomes of a capability call: the call cannot be made as defined, for example because a template will not evaluate. The call is not made, the task fails its turn (see [Task Lifecycle](./capabilities/task-lifecycle.md#errored)), and the model never sees it.

**Interrupt** — A command that cancels a task's work in flight and returns it to `idle` with its conversation intact. Input queued before the interrupt is still processed.

**Message** — One side of a task's conversation: an input or an output. Its content is a [TaskIO](./capabilities/task-io.md) under `data`, beside its own `received_at`, `committed_at` and `error`. Answering one input may take many turns.

**Middleware** — Ordered policy steps evaluated before or after a capability call. Middleware is invisible to the LLM and adds no turns. It is the mechanism for assert-before-call access control, audit logging, input transformation, and capability-level rate limiting. Guardrails use the same steps at the agent's conversational boundary.

**Model Capability** — An ability of the model itself that an agent declares in `model_capabilities`, such as `web_search`, image generation or PDF understanding. It has a record in the task context like any other capability. See [Agent](./resources/agent.md#model-capabilities).

**Mount** — The scoped storage an agent's files live in. An agent's `mount` field is a list of any of `workspace`, `agent` and `task`, each contributing one virtual root — `workspace://`, `agent://`, `task://` — that files are referenced under. An absent field defaults to `[task]`; an explicit `[]` is the only way to say no mount. When the list is non-empty, the `mount.attach()`/`mount.stat()`/`mount.write()`/`mount.copy()`/`mount.list()` CEL functions are available.

**Namespace** — The scope a runtime holds a set of resources in. Whether a runtime has one or many, and what they map to, is implementation-defined.

**Pending Input** — An input the runtime has received but not yet committed to the conversation. It has `received_at` and no `committed_at`, and the model has not seen it.

**Reply** — What an awaited task sends back to the call that awaited it: the `message`, `exposes` and `error` of its output, or its terminal reason if it ended. Also the `tasks.<handle>.reply` call, which gives an awaited task a follow-up input.

**Responsible User** — The human user a task acts for. It is the user who created the task, or, for a task created by another task, that task's responsible user. Credentials that act as the user resolve against them.

**Runtime** — An implementation of the Common Agent Specification. A runtime loads and executes agent, tool and schedule manifests. Where this specification says "the runtime", it refers to any conforming implementation.

**Schedule** — A persistent resource that automatically creates tasks for an agent on a recurring cron cadence. A schedule runs as its owner, is identified by an `id` the runtime assigns, and is not versioned. See [Schedule](./resources/schedule.md).

**Span** — How long a tool runtime keeps a session open: `until_yield`, `until_idle`, `until_eviction` or `until_end`. When a task resumes, the runtime restores what is still in span and releases what is not. See [Tool Runtimes](./resources/tool-runtimes.md).

**Task** — A stateful, persistent conversation session between a user and an agent. A task persists its conversation, capability records, token usage and lifecycle state. Its phase is `idle`, `processing` or `terminal`. A task does not end when the agent responds; it goes idle and waits for its next input. See [Task Lifecycle](./capabilities/task-lifecycle.md).

**Task Notification** — An outstanding call to action for a task's responsible user, carried on the Task Status: an authorisation only they can give, or a review addressed to them. See [Task Status](./capabilities/task-status.md#task-notifications).

**Task Status** — The externally consumable view of a task: its identity, phase, terminal reason, revision and notifications. Consumers poll it. See [Task Status](./capabilities/task-status.md).

**TaskIO** — What one message carries: its `message` prose, an input's `attachments`, and the agent's own keys — its parameters on a task's first input, its `exposes` on an output. See [TaskIO](./capabilities/task-io.md).

**Terminal Reason** — Why a task ended: `completed` (an explicit action, or an idle task reaching its idle lifespan), `errored` (an unrecoverable failure), `restricted` (locked by `on_error: lock`) or `abandoned` (still waiting for a person when its idle lifespan elapsed).

**Tool** — A YAML manifest declaring one or more outbound actions and optionally one or more inbound events. Tools are the integration layer between agents and external systems. The LLM never sees a tool directly — only its individual named actions, presented as callable functions.

**Tool Runtime** — The execution or delivery mechanism declared within a tool. Action runtimes, in an action's `execute` block, determine how a call is executed: `cel`, `stateless_http`, `stateful_session`, `mcp`, `kubernetes_job`, `python` and `classifier`. The receive runtime, in an event's `receive` block, determines how events are delivered: `webhook`. `subscription` and `poll` are reserved. The runtime type is inferred from which sub-key is present.

**Turn** — One entry in the model's conversation: a committed input, a model response, a capability script's result, or a script that could not be run. See [Task Context](./capabilities/task-context.md#turns).

**Version** — The SHA-256 of a resource's canonical spec, written `@<version>` on a reference. See [References and Versions](./concepts.md#references-and-versions).

**Wait** — One of the four outcomes of a capability call: the call cannot be made yet, for example because a connection awaits consent or a remote is at capacity. The task waits, and the call is made when the wait resolves.
