---
id: agent
sidebar_position: 1
title: Agent
description: Full specification of the Agent manifest format for the Common Agent Specification.
---

# Agent

An agent pairs a system prompt with a set of capabilities, defining what an LLM can do, what constraints apply, and how it interacts with the outside world.

An agent is defined by a YAML file with the following schema:

```yaml
kind: "commonagents.info/v1beta2/agent"
name: str
description: str
prompt: str

model: str | None
priority: int | None
mount: list["workspace" | "agent" | "task"]      # default: ["task"]; [] means none

limits:
  max_llm_turns: int | None
  max_prompt_tokens: int | None
  max_completion_tokens: int | None
  max_age: str | None        # duration string, e.g. "2h", "30m"
  max_capability_uses: int | None

parameters:
  type: "object"
  properties: dict[str, ParameterSchema]

capabilities:
  <key>: "*" | Capability

    # The string literal "*" indicates unrestricted access: all sub-capabilities
    # visible to the LLM, no middleware, and no bindings. An empty object {} is
    # NOT valid and MUST be rejected.
    #
    # Capability (object with at least one field):
    #     include: list[str] | None
    #     bindings: dict[str, str] | None
    #     before_first: list[MiddlewareStep] | None
    #     before: list[MiddlewareStep] | None
    #     after: list[MiddlewareStep] | None

model_capabilities: list[str] | None

guardrails:
  before: list[MiddlewareStep] | None
  after: list[MiddlewareStep] | None

exposes:
  <key>: CEL_EXPRESSION | None
```

## Fields

### Identity

1. **`kind`** — Identifies this manifest as an Agent. Must be `"commonagents.info/v1beta2/agent"`.
2. **`name`** — Identifies the agent. A name identifies one resource (see [Concepts](../concepts.md#references-and-versions)).
3. **`description`** — A human-readable description of the agent's purpose.
4. **`prompt`** — The system instruction provided to the LLM. The runtime MAY augment this with additional context.

   Supports `{expression}` interpolation evaluated at task execution time. Available roots:

   | Root | Description |
   |---|---|
   | `context` | The full [task context](../capabilities/task-context.md) |
   | `runtime` | Runtime metadata: `runtime.version`, `runtime.dashboard_url`, `runtime.api_root` |
   | `now` | UTC ISO 8601 timestamp string |

   Example: `"You are helping {context.user.email} with their support tickets."`


### Model & Priority

6. **`model`** — When present, specifies the model the runtime should use for this agent.
7. **`priority`** — When present, specifies the scheduling priority for tasks created from this agent.
8. **`mount`** — The list of storage mount scopes the agent addresses. An **absent** field defaults to `["task"]` — task scope is where a user's attachment lands, where generated media is written, and where a delegated result arrives, so an agent that says nothing about files still receives them. An **explicit empty list** is the only way to say no mount access: `mount.*` template variables and the `mount.*` CEL functions are then unavailable, and file references do not resolve. The two MUST stay distinguishable wherever the document is carried. Each entry contributes one virtual root that files are referenced under. An unrecognised entry MUST be rejected, and so MUST a repeated one. See [Mount](mount.md).
   - `"workspace"` — the workspace's shared scope, referenced as `workspace://name`. Every agent enabling it addresses the same files.
   - `"agent"` — this agent's own scope, referenced as `agent://name`. Persists across every task the agent runs.
   - `"task"` — the running task's scope, referenced as `task://name`. Confined to one conversation.

   The scopes are independent, so `mount: [workspace, agent]` addresses both.

### Limits

9. **`limits`** — When present, defines resource limits for tasks created from this agent. A runtime MUST NOT continue a task past a limit. What it does instead is implementation-defined: terminating the task is one conforming answer, and holding it until something raises the limit is another. A consumer MUST therefore read `status.phase` for what actually happened, and MUST NOT treat reaching a limit as a terminal outcome in itself (see [Task Lifecycle](../capabilities/task-context.md#termination)).
    - `max_llm_turns` — maximum number of LLM turns.
    - `max_prompt_tokens` — cumulative prompt token limit across all LLM calls.
    - `max_completion_tokens` — cumulative completion token limit.
    - `max_age` — wall-clock duration limit (e.g. `"2h"`, `"30m"`).
    - `max_capability_uses` — total number of capability invocations.

### Parameters

10. **`parameters`** — When present, defines the structured input this agent accepts. The schema itself is static — no interpolation. Uses [`ParameterSchema`](../reference/parameters.md) semantics:
    - `required` — a list of names on the parameters object that the caller must supply a value for. A name it does not carry may be omitted, and is null when it is.
    - A property **with** a `default` has it supplied whenever nothing else does, whether or not it is required.
    - `require_binding` — a list of names, a **validation constraint**: the parent agent invoking this sub-agent must supply a binding for each. Without a binding the configuration is invalid. It is the binding that hides the parameter from the LLM.
    - `message` is a **well-known key** of type `str`. It is the prose a message carries, and the primary conversational content of a task's conversation. `message` does not need to be declared in the schema — it is implicitly part of every input. An agent MAY declare `message` in its schema solely to specify a `default` value.
    - `attachments` is the **second well-known key**, of type `list[str]`, each entry a file reference in the agent's own mount written `{scope}://{name}` (see [Mount](mount.md)). It is a key of the input, so it reaches an agent by every route an input does. It is available only to an agent whose `mount` is non-empty — an agent addressing no mount holds no reference — and such an agent MUST NOT declare it even to give it a default. Each entry is put in front of the receiving model, making it an attachment that model is offered, subject to that agent's own input modalities (see [Content](../capabilities/content.md)), and the input keeps the references it named under `attachments` ([TaskIO](../capabilities/task-io.md)). An agent wanting a file as data instead declares an ordinary `type: file` parameter, which its model never sees unless a capability reads it.
    - **These two names are reserved**, and a schema MAY declare either for one purpose only: to give it a `default`. A declaration carrying anything else MUST be rejected. No other name is reserved. `exposes` MUST NOT publish either.
    - Both follow the same required/optional rule as every other parameter, and there is no rule above it: a parameter is required when `required` names it, and its value may come from a capability **binding**, a `default`, or the caller; if nothing supplies one, a required parameter is an error and an unrequired one is null. A capability MAY bind either name. `attachments` carries an empty-list default by construction and is never required; `message` is required only where nothing supplies it. It follows that an agent every one of whose parameters is defaulted or bound accepts an input carrying **nothing at all** — being called is the whole of the instruction — and an implementation MUST NOT impose a minimum on what an input must contain, nor discard one for carrying no `message`.

### Capabilities

A **capability** is anything the LLM can invoke during a task, or that can send inbound events to the task. Capabilities come in three forms:

- **Tool actions** — outbound functions backed by a real execution backend (HTTP, CEL, MCP, etc.). The LLM never sees the raw tool — only its individual named actions, presented as callable functions.
- **Tool events** — inbound signals from external platforms. When a tool is declared as a capability, all of its events are automatically subscribed. Events inject input into the task using the tool's `message` template, scoped by the agent's bindings. See [Events](../capabilities/events.md).
- **Agent delegation** — another agent exposed as a capability. When invoked, the runtime creates an autonomous child task that runs its own conversation loop and returns its output as a capability result. Unlike a tool action it is reached by delegating THROUGH the agent rather than calling it, because a delegation carries more than the sub-agent's own parameters — see [Sub-Agent Delegation](#sub-agent-delegation).

11. **`capabilities`** — Defines the capabilities available to this agent. Each key references a tool or another agent, in one of the forms given in [References and Versions](../concepts.md#references-and-versions), and MAY carry an `@<version>` suffix to pin that capability to exact content rather than to whatever is current. Each value is either `"*"` or a `Capability` object.

    **`"*"` (wildcard)** — All actions are visible to the LLM and all events are subscribed, with no middleware and no bindings.

    **`Capability` object:**

    ```yaml
    include: list[str] | None
    bindings: dict[str, str] | None
    before_first: list[MiddlewareStep] | None
    before: list[MiddlewareStep] | None
    after: list[MiddlewareStep] | None
    ```

    - **`include`** — When present, only the named actions **and events** are active. Actions not in the list are hidden from the LLM; events not in the list are not subscribed. An explicit empty list `[]` hides all actions and subscribes to no events. No interpolation.
    - **`bindings`** — Each value is a template whose `{...}` tokens are CEL expressions evaluated when the LLM calls the capability; a call made from middleware passes its own arguments. A value that is exactly one token delivers that expression's result with its type intact; one mixing literal text or several tokens composes a string. Available roots: `context`, `runtime`, `now`. Binding values populate `parameters.*` which the tool's event `receive.filter` expressions can reference to scope which events are routed to this agent. See [Bindings](../capabilities/bindings.md).
    - **`before_first`** — Middleware steps evaluated before the first invocation of this capability in a task only.
    - **`before`** — Middleware steps evaluated before every action invocation **and** before every incoming event activation. When evaluated for an event, the `event` variable is available in CEL scope. Use `!has(event) || <condition>` for assertions that should only apply to events. See [Events](../capabilities/events.md).
    - **`after`** — Middleware steps evaluated after every action invocation, before the result is returned to the LLM. Also evaluated after each incoming event is formatted, before it is committed as input; `output` is then the formatted input. Use `has(event)` to apply transforms only to event-originated turns.

    See [Middleware](../capabilities/middleware.md) for the full step specification.

### Sub-Agent Delegation

When a capability key references another agent, the runtime presents it to the LLM as a value to delegate through rather than a function to call:

```
analyst.send("summarise this")
analyst.send("and this one", ["workspace://contract.pdf"]).reply_to(task_id)
```

`send` supplies the sub-agent's input — `message` first, then `attachments`, then its own declared parameters — so a parent hands files over exactly as any caller of that agent would, and delegation adds no key of its own. `reply_to` names an existing child to continue instead of creating one; it is a call rather than an argument so that it cannot collide with a name the sub-agent declared. The two MAY be written in **any order** — a capability call is a value the script builds, so nothing has happened when the next is read.

When the call is made, a child task is created that runs autonomously; its output or error is returned to the parent as a capability result.

A delegation offers two **actions**: `send`, above, and `describe`, which answers with the sub-agent's current parameters and creates nothing. Each is a capability of its own, named and recorded exactly as a tool's actions are — `analyst.send` and `analyst.describe` (see [Task Context](../capabilities/task-context.md#capability-keys)). `reply_to` is not an action: it qualifies a `send`.

A file passed in `attachments` is a reference and never bytes. It reaches the child as an attachment of its input, so it is subject to the child's own input modalities exactly as any other content is — a file whose modality the child has not declared is named to it and does not reach it as the document it is (see [Mount](mount.md)). A reference passed to a parameter the sub-agent declares `type: file` is an ordinary input value instead, for the sub-agent's own capabilities to act on. Either MAY be supplied by a binding rather than by the model, which is how a parent hands over a file it chose rather than one the model named.

A reference given to the child MUST resolve in the **child's** mount, because a reference only ever names the mount of the agent holding it. See [Content](../capabilities/content.md) for what crossing a task boundary requires of the reference, and [Mount](mount.md) for the scopes one can name.

### Model Capabilities

12. **`model_capabilities`** — Model-native capabilities the agent can use. They cover both model-internal features, like web_search, and input and output modalities.

    - `"web_search"` — Enables LLM-native web search grounding.
    - `"image_generation"` — Enables LLM-native image generation. **Requires** `task` in `mount` — generated media is a platform write, and `task://` is its only destination.
    - `"audio_generation"` — Enables LLM-native audio generation. **Requires** `task` in `mount`.
    - `"video_generation"` — Enables LLM-native video generation. **Requires** `task` in `mount`.
    - `"image_understanding"` — Enables the agent to directly receive images as input. Note that the model doesn't need to understand images to be able to interact with them (it can still move them, and pass them through normal capabilities).
    - `"audio_understanding"` — Enables the agent to directly receive audio as input.
    - `"video_understanding"` — Enables the agent to directly receive video as input.
    - `"pdf_understanding"` — Enables the agent to directly receive PDF (`application/pdf`) files as input.
    - `"file_understanding"` — Enables the agent to directly receive file input of any MIME type, not only the recognised media modalities. This is an escape hatch for models known to accept arbitrary attachments; honoured only where the wire protocol can carry arbitrary bytes.

    A model capability name may not duplicate a key in the `capabilities` map. If a runtime or model doesn't support a particular model capability, it MAY reject agent manifests at write time, and MUST warn at task creation time.  

### Guardrails

13. **`guardrails`** — When present, defines middleware steps evaluated at the agent's input/output boundary. `before` steps are evaluated when the agent receives input; `after` steps are evaluated before the agent responds. Uses the same middleware step field semantics as capability middleware. See [Middleware](../capabilities/middleware.md).

### Exposes

14. **`exposes`** — When present, the runtime appends these key-value pairs to the response returned to the caller. Each value is a **full CEL expression** evaluated against the task context. Available roots: `context`, `input`, `output`, `now`, `runtime`. See [Task Context](../capabilities/task-context.md).

## Example

```yaml
kind: "commonagents.info/v1beta2/agent"
name: "coder_agent"
description: "An autonomous software engineer that responds to PR feedback."
prompt: |
  You are an expert software engineer helping {context.user.email}.
  Open pull requests, push commits, and address review feedback.

model: "gemini/gemini-2.5-flash"
mount: [agent]   # mount.* CEL functions enabled; files are agent://name

limits:
  max_llm_turns: 20
  max_age: "2h"

capabilities:
  github_file:
    bindings:
      owner: "buoyant-systems"
      repo:  "agent-mesh"

  github_pr:
    bindings:
      owner: "buoyant-systems"
      repo:  "agent-mesh"
    event_timeout: "48h"   # override tool default (72h), clamped to tool max (168h)
    include: [create_pr, comment, review]   # expose create_pr action; subscribe to comment + review events
    before:
      - assert: "context.capabilities['github_pr'].count_successful < 20"
        deny_message: "Action limit reached for this session."
      - assert: "!has(event) || event.author != 'agentmesh-bot'"
        deny_message: "Ignoring bot events."

guardrails:
  before:
    - assert: "size(input.message) < 50000"
      deny_message: "Input too large."
```
