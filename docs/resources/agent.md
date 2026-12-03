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
kind: "commonagents.info/v1/agent"
name: str
description: str
prompt: str

model: str | None                                # "provider/model"
reasoning: "off" | "low" | "medium" | "high" | "max" | None
priority: int | None
mount: list["workspace" | "agent" | "task"]      # default: ["task"]; [] means none

limits:
  max_llm_turns: int | None
  max_cumulative_tokens: int | None
  max_output_tokens_per_turn: int | None
  notify_over_percent: int | None    # 1-99, a percentage of max_cumulative_tokens
  max_age: str | None                # duration string, e.g. "2h", "30m"
  max_capability_uses: int | None

parameters:
  type: "object"
  properties: dict[str, ParameterSchema]

capabilities:
  <key>: "*" | Capability

    # The string literal "*" indicates unrestricted access: all sub-capabilities
    # visible to the LLM, no middleware, and no bindings. An empty object {} is
    # not valid and MUST be rejected.
    #
    # Capability (object with at least one field):
    #     include: list[str] | None
    #     bindings: dict[str, str] | None
    #     before_first: list[MiddlewareStep] | None
    #     before: list[MiddlewareStep] | None
    #     after: list[MiddlewareStep] | None
    #     on_error: "model" | "after" | "lock" | None

model_capabilities: list[str] | None

guardrails:
  before: list[MiddlewareStep] | None
  after: list[MiddlewareStep] | None
  on_error: "caller" | "after" | "lock" | None

exposes:
  <key>: CEL_EXPRESSION | None
```

## Fields

### Identity

1. **`kind`** — Identifies this manifest as an Agent. Must be `"commonagents.info/v1/agent"`.
2. **`name`** — Identifies the agent. A name identifies one resource (see [Concepts](../concepts.md#references-and-versions)).
3. **`description`** — A human-readable description of the agent's purpose.
4. **`prompt`** — The system instruction provided to the LLM. The runtime MAY augment this with additional context.

   Supports `{expression}` interpolation evaluated at task execution time. Available roots:

   | Root | Description |
   |---|---|
   | `context` | The full [task context](../capabilities/task-context.md) |
   | `runtime` | Runtime metadata: `runtime.version`, `runtime.api_root` |
   | `now()` | The current UTC time as an ISO 8601 string, read once per evaluation |

   A prompt is prose, and braces in prose are common. A `{…}` token that does not parse as CEL, or that names none of these roots, is prose and is passed to the model as written. A token that names one of these roots is an expression and MUST compile in this scope. An expression that reads `parameters` or `session`, or calls `connection()`, MUST be refused at save. An expression that fails when the task runs is left in the prompt verbatim; it does not fail the task.

   Example: `"You are helping {context.user.email} with their support tickets."`

### Model & Priority

5. **`model`** — When present, names the model the runtime should use, written `provider/model`. Only the first `/` separates the two, so a model id that contains `/` is read intact. An implementation MUST refuse at save a value with no provider prefix, or one naming a provider it does not know. An implementation MAY also refuse a model when a task is created. When absent, the runtime uses its default model for the agent's declared capabilities.
6. **`reasoning`** — When present, sets how hard the model thinks before it answers: `off`, `low`, `medium`, `high` or `max`. Any other value MUST be rejected. When absent, the model reasons at its provider's default. The runtime maps the level onto the provider's own control, and sends nothing to a model that has none. `off` asks for no reasoning, or for the least the model allows. A task MUST keep the level it was created with for its whole life.
7. **`priority`** — When present, specifies the scheduling priority for tasks created from this agent.
8. **`mount`** — The storage scopes the agent addresses. An absent field means `["task"]`; an explicit `[]` means no mount. Entries are `workspace`, `agent` and `task`. See [Mount](mount.md).

### Limits

9. **`limits`** — When present, defines resource limits for tasks created from this agent. When absent or empty, no limits apply. Every count MUST be at least 1, and a value that breaks a rule below MUST be rejected at save.
    - `max_llm_turns` — the maximum number of model turns. It counts generations only, not capability results or inputs.
    - `max_cumulative_tokens` — the maximum total tokens across every model call of the task, all categories in and out summed. The runtime checks it before each generation, against what is spent plus the projected input of the next request, so the request that would cross it is never sent.
    - `max_output_tokens_per_turn` — the maximum output of one generation, reasoning included. It is sent to the provider as the request's output limit. A generation cut off by it gets one corrective turn; a second in a row reaches the limit. When it is set and `reasoning` is set to a level other than `off`, it MUST be at least 2048.
    - `notify_over_percent` — a percentage, from 1 to 99, of `max_cumulative_tokens`, which it requires. Before each generation where usage is over this share, the runtime tells the model how many tokens it has used and what the budget is.
    - `max_age` — the maximum wall-clock duration of a task, as a positive duration string (`"2h"`, `"30m"`).
    - `max_capability_uses` — the maximum number of capability invocations.

    A runtime MUST NOT continue a task past a limit. It holds the task: the task stops where the next generation or capability call would start, stays `processing`, and resumes when the limit is extended. An extension raises the limit for that one task and never changes the agent. For a count, the effective limit is the agent's value plus every extension granted. For `max_age`, which keeps running while the task is held, an extension of duration `D` sets the deadline to the later of the current time and the current deadline, plus `D`. See [Task Lifecycle](../capabilities/task-lifecycle.md#holds).

### Parameters

10. **`parameters`** — When present, defines the structured input this agent accepts. The schema itself is static — no interpolation. Uses [`ParameterSchema`](../reference/parameters.md) semantics:
    - `required` — a list of names on the parameters object that the caller must supply a value for. A name it does not carry may be omitted, and is null when it is.
    - A property **with** a `default` has it supplied whenever nothing else does, whether or not it is required.
    - `require_binding` — a list of names that a parent agent delegating to this agent MUST bind. See [Bindings](../capabilities/bindings.md#require_binding).
    - `message` (string) and `attachments` (list of file references) are well-known keys every input may carry without declaring them. A schema MAY declare either only to give it a `default`. An implementation MUST reject a declaration that carries anything else. `required` MAY name `attachments`, and the task's first input must then hand over at least one file. `required` MUST NOT name `message`, and `require_binding` MUST NOT name either key. `attachments` is available only to an agent with a non-empty mount, so an agent with an empty mount MUST NOT require it. `exposes` MUST NOT publish either key. See [TaskIO](../capabilities/task-io.md) for when each key is required.

    **Parameters come with a task's first input only.** A follow-up input — the caller's next message, or a [reply to an awaited task](../capabilities/awaited-tasks.md#giving-a-follow-up-input) — carries `message` and `attachments` and nothing else. An implementation MUST refuse a follow-up carrying any other key, as the caller's error. The first input's values are what the task runs with.

    A task's input meets the same type and constraint checks as any parameter value ([Parameter Pipeline](../reference/parameters.md)): an input that breaks them is refused as the caller's error.

    A binding that reads `context.input[N].data.<key>` MUST name a well-known key or a parameter this schema declares. An implementation MUST refuse at save a binding that reads any other key.

### Capabilities

A **capability** is anything the LLM can invoke during a task. The `capabilities` map declares two forms:

- **Tool actions** — outbound functions backed by a real execution backend (HTTP, CEL, MCP, etc.). The LLM never sees the raw tool — only its individual named actions, presented as callable functions.
- **Agent delegation** — another agent exposed as a capability. Invoking it gives that agent a task and awaits its reply. See [Sub-Agent Delegation](#sub-agent-delegation).

Model capabilities, such as web search, are declared separately in [`model_capabilities`](#model-capabilities).

Listing a tool also subscribes the task to that tool's events. An event arrives as a new input to the task and passes through the agent's guardrails, not through the capability's middleware. See [Events](../capabilities/events.md).

11. **`capabilities`** — Defines the capabilities available to this agent. Each key references a tool or another agent, in one of the forms given in [References and Versions](../concepts.md#references-and-versions), and MAY carry an `@<version>` suffix to pin that capability to exact content rather than to whatever is current. For a delegation, the suffix pins the version the child runs ([Which definition the child runs](../capabilities/awaited-tasks.md#which-definition-the-child-runs)). Each value is either `"*"` or a `Capability` object.

    A key written with dashes in place of underscores names the same resource. An implementation MUST read it in the underscore form once, when the document is saved. A plain key resolves to a tool, then to an agent, and then to a tool the implementation provides under that name, if any. A key with a version suffix never resolves to an implementation-provided tool. An implementation MUST refuse at save:
    - two keys that resolve to the same resource, such as `helper` and `helper@<version>`;
    - a key whose capabilities would be called on the receiver `tasks`, which is reserved for [awaited tasks](../capabilities/awaited-tasks.md);
    - a tool and a delegation that share a receiver, where the tool has an action named `send`, `reply` or `copy_file`, since the model could not tell that action from the delegation's own call.

    **`"*"` (wildcard)** — All actions are visible to the LLM and all events are subscribed, with no middleware and no bindings.

    **`Capability` object:**

    ```yaml
    include: list[str] | None
    bindings: dict[str, str] | None
    before_first: list[MiddlewareStep] | None
    before: list[MiddlewareStep] | None
    after: list[MiddlewareStep] | None
    on_error: "model" | "after" | "lock" | None
    ```

    - **`include`** — When present, only the named actions **and events** are active. An action not in the list is hidden from the LLM, but middleware MAY still call it. An event not in the list is not subscribed. An explicit empty list `[]` hides every action from the LLM and subscribes to no events. No interpolation.
    - **`bindings`** — Supplies parameter values the LLM never sees. Each value is a `{…}` template evaluated against the task context when the LLM calls the capability; a value with no token is a literal. A bound parameter is removed from what the model is shown, and a model call that passes one is refused. Bindings apply only to the LLM's calls: a call made from middleware passes its own arguments. See [Bindings](../capabilities/bindings.md).
    - **`before_first`** — Middleware steps evaluated before the first invocation of this capability in a task only. Whether one has happened is read from the capability's recorded invocations.
    - **`before`** — Middleware steps evaluated before every invocation of this capability.
    - **`after`** — Middleware steps evaluated after every invocation, before the result is returned to the LLM.
    - **`on_error`** — Where the capability's own failure goes: to the model (`model`, the default), through the `after` list (`after`), or nowhere, locking the task (`lock`). It applies to a tool's error and to an awaited task's error reply or end alike.

    See [Middleware](../capabilities/middleware.md) for the full step specification. Middleware running on event activations is a proposal and not part of v1 (see [Proposed](../proposed.md#events-through-capability-middleware)).

### Sub-Agent Delegation

When a capability key references another agent, the model calls it through one action, `send`:

```
analyst.send("summarise this")
analyst.send("and this one", ["workspace://contract.pdf"])
tasks.analyst_1.reply("and the Q3 figures too")
```

`send` is a capability named and recorded as a tool's actions are — `analyst.send` (see [Task Context](../capabilities/task-context.md#capability-keys)). It gives the sub-agent's input: `message` first, then `attachments`, then the sub-agent's own declared parameters in a fixed order shown to the model. A map of named arguments is accepted too. `send` always creates a **new** child task. It declares `await: task`, so the call waits for the child's reply, and its result carries a **handle** — `analyst_1` — that addresses the child afterwards.

The child is continued through its handle, not through the delegation: `tasks.analyst_1.reply(message, attachments)` gives it a follow-up input, and `tasks.analyst_1.copy_file(name)` copies one of its files into the parent's `task://` scope. No binding applies to a `reply`. See [Awaiting a Task](../capabilities/awaited-tasks.md).

A key with a version suffix pins the sub-agent: the child runs that version. A key without one runs the sub-agent's current definition, read when `send` is called, so agents that call one another can be updated independently. A call the definition cannot take creates no child: `send` fails with an error that carries the parameters to write it against. See [Which definition the child runs](../capabilities/awaited-tasks.md#which-definition-the-child-runs).

The child's reply carries its `message`, its `exposes` keys and its `error`, and nothing else ([What a reply carries](../capabilities/awaited-tasks.md#what-a-reply-carries)).

**Handing over files.** A file passed in `attachments` is a reference and never bytes. It reaches the child as an attachment of its input, subject to the child's own input modalities: a file whose modality the child has not declared is named to the child, and its content is not shown. A reference passed to a parameter the sub-agent declares `type: file` is an ordinary input value, for the child's capabilities to act on. Either MAY be supplied by a binding rather than by the model.

1. A reference the parent passes names the **parent's** mount. One naming a scope the parent does not address, or a file that is not there, MUST be refused, naming the roots that are available.
2. The `attachments` argument is offered to the parent's model only where a hand-over can succeed: the parent has a mount, and the child either addresses `task` or shares a scope with the parent.
3. If the sub-agent requires `attachments`, the parent's `send` schema marks it required. An agent that delegates to such a sub-agent and cannot hand files to it MUST be refused when it is saved, because no `send` could succeed.

How the file reaches the child's mount, forwarded or copied, is specified in [Content: Crossing a task boundary](../capabilities/content.md#crossing-a-task-boundary).

### Model Capabilities

12. **`model_capabilities`** — Model-native capabilities the agent relies on. They cover both model-internal features, like web search, and input and output modalities.

    - `"web_search"` — Declares that the agent relies on searching the web. Where the model performs the search, each grounded response is recorded at `context.capabilities.web_search` as one invocation, with `{"search_queries": [...]}` as its input and `{"sources": [{"uri", "grounding_uri", "title"}, ...]}` as its output. `grounding_uri` is the link the provider published and is always present; `uri` is the page it leads to, absent where it could not be determined. An implementation MAY perform the search with a tool instead; the task then carries an ordinary capability named `web_search`, recorded as tool actions are.
    - `"image_generation"` — Enables LLM-native image generation. **Requires** `task` in `mount` — generated media is a runtime write, and `task://` is its only destination.
    - `"audio_generation"` — Enables LLM-native audio generation. **Requires** `task` in `mount`.
    - `"video_generation"` — Enables LLM-native video generation. **Requires** `task` in `mount`.
    - `"image_understanding"` — Enables the agent to directly receive images as input. Without it, the agent can still pass image files to capabilities.
    - `"audio_understanding"` — Enables the agent to directly receive audio as input.
    - `"video_understanding"` — Enables the agent to directly receive video as input.
    - `"pdf_understanding"` — Enables the agent to directly receive PDF (`application/pdf`) files as input.
    - `"file_understanding"` — Enables the agent to directly receive file input of any MIME type, not only the recognised media modalities. This is an escape hatch for models known to accept arbitrary attachments; honoured only where the wire protocol can carry arbitrary bytes.

    An unknown name MUST be rejected at save. So MUST a name that resolves to the same `context.capabilities` receiver as a key in the `capabilities` map, because the two share that namespace.

    Whether a model can perform a capability depends on the wire protocol that carries the request as well as on the model. An implementation MUST decide support per protocol and per model, and MUST report a capability it cannot confirm as unsupported. A capability the effective model cannot perform is reported as a warning on the agent and on its tasks, and the request is not made as though it were supported. A generation capability needs `task` in `mount`, and an understanding capability needs a non-empty `mount`; a task MUST NOT be created on an agent that declares one without what it needs ([What a mount must hold](mount.md#what-a-mount-must-hold)). Neither case is a reason to refuse the agent at save, whether the agent names a model or takes the default.

### Guardrails

13. **`guardrails`** — When present, defines middleware steps evaluated at the agent's input/output boundary. `before` steps are evaluated when the agent receives input; `after` steps are evaluated before the agent responds. Uses the same middleware step field semantics as capability middleware. `on_error` says what the caller is told when the task fails its turn: nothing more (`caller`, the default), what `after` makes of the failure (`after`), or that the task was locked (`lock`). See [Middleware](../capabilities/middleware.md).

    Besides letting an input through, a guardrail can answer it in three ways:
    - **An early answer** from `before` (`answer()`): no generation runs. The input is recorded on the task, and the answer passes through `after` and becomes the task's output. Neither the input nor the answer is added to the model's conversation.
    - **A denial, or an error sent to `caller`**, from `before`: the input is refused. It is recorded on the task and never added to the model's conversation, and the task's output is the deny message. Both carry `error: denied_by_input_guardrail`.
    - **A denial, or an error sent to `caller`**, from `after`: the model's response is withheld, and the task's output is the deny message with `error: denied_by_output_guardrail`.

### Exposes

14. **`exposes`** — When present, the runtime adds these key-value pairs to each output the agent produces. Each value is a **full CEL expression**, evaluated when the output commits. Available roots: `context`, `task` and `now()`. An exposed value MUST NOT call a capability or wait, and an implementation MUST refuse at save an expression that does. A key whose expression fails is absent from the output. A key MUST NOT be `message` or `attachments`. See [Task Context](../capabilities/task-context.md).

    `sources` is an optional **well-known key**: an agent that publishes it lists what the run took into the model's context, so that a client can show it without knowing the agent. Each entry is a file, `{path, hash}`, or a page, which carries `grounding_uri` or `uri` and a `title`. An entry that is itself a list contributes its members, one level deep, so a list of per-search source lists can be published as it is. A reader MUST discard an entry that matches neither shape.

### Status

An implementation MAY report warnings about an agent — a capability reference that resolves to nothing, an expression that does not compile, a model capability the effective model cannot perform — outside the manifest. Such warnings are computed when the agent is read and are not part of the document.

## Example

```yaml
kind: "commonagents.info/v1/agent"
name: "coder_agent"
description: "An autonomous software engineer that responds to PR feedback."
prompt: |
  You are an expert software engineer helping {context.user.email}.
  Open pull requests, push commits, and address review feedback.

mount: [agent]   # mount.* CEL functions enabled; files are agent://name

limits:
  max_llm_turns: 20
  max_age: "2h"

capabilities:
  github_file:
    bindings:
      owner: "acme"
      repo:  "website"

  github_pr:
    bindings:
      owner: "acme"
      repo:  "website"
    include: [create_pr, comment, review]   # offer create_pr; subscribe to the comment and review events
    before:
      - assert: "context.capabilities.github_pr.create_pr.count_successful < 20"
        deny_message: "Pull request limit reached for this task."

guardrails:
  before:
    - assert: "size(input.message) < 50000"
      deny_message: "Input too large."
```
