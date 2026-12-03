---
id: middleware
sidebar_position: 1
title: Middleware
description: Middleware steps — assert and transform — that gate capability calls and an agent's input and output.
---

# Middleware

The specification provides two layers of policy enforcement, both invisible to the LLM — steps consume no turns and appear in no conversation history, except through what they return.

**Capability middleware** runs before and/or after the LLM's calls to a capability. It is declared on an agent's capability configuration.

**Guardrails** are the same mechanism at the agent's input/output boundary: they gate what the agent receives and what it sends, across the entire conversation.

Middleware runs only for the LLM's calls and the task's own input and output. A capability called from middleware runs no middleware of its own. A [`tasks.<handle>.reply`](awaited-tasks.md#giving-a-follow-up-input) is a call of the capability that opened the awaited task, and runs that capability's middleware with `{message, attachments}` as `input`.

```yaml
MiddlewareStep:
  # Exactly one of assert or transform MUST be set.
  assert: str | None         # CEL expression that must be truthy
  transform: str | None      # CEL expression whose value replaces what flows through

  # Filters
  condition: str | None      # CEL gate — skip step if falsy

  deny_message: str | None   # assert only — {expression} template returned on denial
  on_error: "model" | "caller" | "after" | "lock" | "ignore" | None   # what each position admits: see Errors
```

Steps are placed in ordered `before`, `before_first`, and `after` lists and MUST be executed sequentially.

## Assert

A truthy value passes; a falsy value **denies** (see [Denial](#denial)).

## Transform

The value replaces what flows through the pipeline, and subsequent steps run with it.

| List | The value replaces | Seen as |
|---|---|---|
| Capability `before` / `before_first` | The arguments the LLM provided | `input` |
| Guardrail `before` | The arriving input: its `message` and parameters | `input` |
| Capability `after` | The capability's result, or a failure `on_error: after` sent there | `output`, or `error` |
| Guardrail `after` | The model's response, or a failure `on_error: after` sent there | `output`, or `error` |

1. A `before` transform MUST NOT set a parameter the agent binds. The transformed input is validated as the original would have been.
2. Where a transformed value becomes a message — the model's view of a result, or the task's output — a string is its text and any other value is encoded as JSON.

```yaml
- transform: "{'to': input.to, 'body': '[redacted]'}"            # before
- transform: "{'id': output.id, 'status': output.status}"        # after
```

## After a Failure

An `after` list runs on results. It runs on a failure only where an `on_error: after` sent one there (see [Errors](#errors-on_error)).

1. On a failure `output` is `null` and `error` is the failure's text. On a result `error` is `null`.
2. A transform's value replaces the failure's text, whatever the value, and is what the LLM or caller receives. The task context still records that the call failed.
3. A denial replaces the failure's text with `deny_message`.
4. A step in a list that meets failures and reads `output` says `error == null` in its `condition`.

```yaml
crm:
  on_error: after
  after:
    - condition: "error == null"
      transform: "{'id': output.id, 'status': output.status}"
    - condition: "error != null"
      transform: "error + ' Retry with a smaller page size.'"
```

## Calling Capabilities

`assert` and `transform` expressions MAY call the agent's capabilities. A call is written with the capability's name, as it appears in `context.capabilities`, without any `agent://` scheme: `crm.search({'query': 'acme'})`, or `analyst.send('…')` for a sub-agent. Arguments are positional or a map. A call is made where its value is read: a field access, an index, a comparison, an argument to another call, or the expression's value. A call that is only negated, combined with `&&`/`||`, converted, or never read MUST fail the expression (see [CEL: Calls are values](../reference/cel.md#calls-are-values)).

1. Its value is the result. A call that fails, or could not be made at all, errors the step, and the step's `on_error` decides where that goes (see [Errors](#errors-on_error)). Whether a call succeeded is read from the task context, never from its value.
2. It MAY reach a capability the agent's `include` list hides from the LLM.
3. Its arguments are exactly those passed: [bindings](bindings.md) apply only to the LLM's calls. A required parameter the expression does not pass takes its default, or the call fails.
4. It is recorded on the task context as the LLM's calls are; a call that was never made records no invocation.
5. A wait it meets — a credential, a user's authorisation, a runtime at capacity — holds the step until the wait ends. A call already completed MUST NOT be dispatched again.
6. `condition` and `deny_message` MUST NOT call capabilities.
7. A capability's name is not a value. Reading it instead of calling it — `has(crm.error)`, `crm == x` — MUST be refused where it is written.
8. Middleware cannot write calls on an awaited task's handle. `tasks` is not available in middleware, so `tasks.<handle>.reply` and `tasks.<handle>.copy_file` cannot be called there.

## Answering Early

`answer(value)` ends a `before` or `before_first` pipeline with `value` as the answer. It MUST be a transform's whole value, or a branch of a conditional in that position.

The remaining `before` steps do not run, and neither does what the pipeline guards; the answer passes through the `after` list.

- **Capability:** the capability is not called, and no invocation is recorded. The answer is the call's successful result.
- **Guardrail:** no generation runs. The input is recorded on the task, and the answer is the task's output. Neither is added to the model's conversation. If the input arrived while a turn was in progress, that turn continues as though the input had not arrived.

```yaml
- transform: "answer(crm.search({'query': 'acme'}))"
```

## Denial

A denial returns `deny_message` in place of what the pipeline guards, and nothing after it runs.

| List | Effect |
|---|---|
| Capability `before` / `before_first` | The capability is not called; the LLM receives the message as the call's error. |
| Capability `after` | The LLM receives the message as the call's error, instead of the result or the error the call failed with. |
| Guardrail `before` | The input is refused: recorded, never shown to the model. The turn's output is the message. Both carry [`error`](task-io.md): `denied_by_input_guardrail`. |
| Guardrail `after` | The response is withheld. The conversation keeps it as the record, marked withheld, and every later request to the model carries the message in its place. The turn's output is the message, with `error: denied_by_output_guardrail`. |

`deny_message` is an `{expression}` template. When it is absent, or cannot be rendered, the message is "Not allowed by this agent's policy."

Where the step denied after waiting on a [`review()`](#review) that the reviewer denied with a message, the denial's text is the `deny_message` followed by `The reviewer said: ` and that message.

Denying an event activation is a proposal and not part of v1 (see [Proposed](../proposed.md#events-through-capability-middleware)).

```yaml
- assert: "float(input.amount) <= 500.00 || review()"
  deny_message: "Refund of {input.amount} was not approved."
```

## Errors (`on_error`)

A step **errors** when an expression cannot be evaluated, or when a capability call could not be made at all — an unknown capability, arguments that do not fit its parameters, a runtime the implementation cannot reach. A call that was made and failed is not an error of the step: its failure is a value.

A capability **fails** when a call it was given did not produce a result: the tool answered with an error, or an awaited task replied with an error or ended. A delegation fails as any capability does.

An error is delivered as plain text, with no wrapper. Whether a call failed is recorded on the task context by the implementation, and no step changes that record.

`on_error` says where an error goes. It is set on a step for its errors, on a capability for the capability's failures, and on `guardrails` for a failed task.

| Value | Where the error goes |
|---|---|
| `"model"` | To the LLM as the call's error. Nothing after it runs. |
| `"caller"` | To the caller, as a guardrail's refusal: the input is refused or the response withheld, and the turn's output is the error. |
| `"after"` | Into the `after` list as a failure ([After a Failure](#after-a-failure)); from a step in `after`, into the steps that follow. |
| `"lock"` | The task halts permanently, with `terminal_reason: restricted`. |
| `"ignore"` | The step is skipped. Discouraged on an `assert`, which then lets through what it could not check; an implementation SHOULD warn of it. |

| Set on | Admits | Default |
|---|---|---|
| A capability's step | `model`, `after`, `lock`, `ignore` | `model` |
| A capability | `model`, `after`, `lock` | `model` |
| A guardrail step | `caller`, `after`, `lock`, `ignore` | `caller` |
| `guardrails` | `caller`, `after`, `lock` | `caller` |

A denial is not an error, and goes where the list's denials go whatever `on_error` says.

### A Failed Task

A task **fails its turn** for the causes listed in [Task Lifecycle](task-lifecycle.md#errored), and then ends `errored`. `guardrails.on_error` decides what its caller is told first:

- `caller` (the default): nothing more. The task ends with no output, and a caller awaiting one receives the terminal reason.
- `after`: `guardrails.after` runs on the failure. What it produces is committed as the task's output — an ordinary output, without `error` — and replies to its callers. The task then ends `errored`.
- `lock`: the task ends `restricted` instead.

1. Capability calls still in flight are cancelled before `guardrails.after` runs.
2. A step in `guardrails.after` that errors under `caller` ends the list, and the task ends as it would under `caller`, with no output. Under `lock` it ends `restricted`. Under `after` or `ignore` the list continues.
3. Some ends are not turn failures and run nothing: a task whose state the runtime cannot read, a task ended by its idle lifespan, and a task terminated on request.

```yaml
guardrails:
  on_error: after
  after:
    - condition: "error != null"
      transform: "'Could not finish: ' + error"
```

## Waiting

Some functions wait for something outside the task. They are available in `assert` and `transform` only. A `condition` or `deny_message` is answered at once and cannot wait, so an implementation MUST refuse at save a wait written there.

| Function | Waits for |
|---|---|
| `review()`, `review(reviewer)` | A reviewer's decision (see [`review()`](#review)) |
| `wait(timestamp)` | An absolute UTC time, written in RFC 3339 |
| `wait_relative(duration)` | A duration after the pipeline started, such as `"5m"` |
| `connection('x').consent()` | Consent for the connection `x`. It answers `true` at once when the task already holds it; otherwise it waits for a decision and answers `true` on a grant and `false` on a decline. |

Two related functions read without waiting for a decision: `connection.consents()` lists the connections the task holds consent for, and `connection.exists()` lists the connections that have a usable credential for the responsible user. Both are sorted.

A step that waits holds the task until the wait ends, then evaluates again from its recorded answers. Waits whose arguments do not depend on one another start together and are awaited concurrently. Times are anchored to the start of the pipeline, so `wait_relative("5m")` combined with `wait_relative("10m")` waits ten minutes, not fifteen.

Using a connection needs no `.consent()` step before it: the use asks for consent itself. `.consent()` is for asking before work that will need the connection, or before handing it to another task.

```yaml
- assert: "connection('warehouse').consent()"
  deny_message: "Not started: the warehouse connection was declined."
```

### `review()`

`review(reviewer)` waits until the input or output is approved, and returns the decision. It belongs in an `assert`: an implementation MUST refuse at save a `transform` whose value is a `review()` call, because the decision would replace the input.

- `review()` asks the responsible user.
- `review("<email>")` asks a user the implementation can route the review to by that address.
- `review("agent://{name}")` asks an agent, which decides in a task of its own. The reference takes a form given in [References and Versions](../concepts.md#references-and-versions), such as `agent://{name}` or `agent://{path}/{name}`, and MUST NOT carry a version suffix. The agent MUST expose `approved`, a bool, and MAY expose `reason`. Its first output decides: `approved: true` approves, and anything else, or a task that ends without an output, denies.

1. Any other reviewer is an error of the step. A reviewer written as a literal MUST be checked at save: an agent reviewer MUST exist and expose `approved`.
2. A review that nobody can decide, such as one naming an address with no user or an agent that does not exist, is denied when it is raised.
3. A reviewer is shown what it decides on. For a capability step that is the gated call, `{action, input}`. For a guardrail it is the input or output the guardrail holds.
4. A task that a reviewing agent runs cannot itself call `review()` with an agent reviewer. A chain of reviews ends with a user.

```yaml
# The responsible user reviews before a write capability executes
- assert: review()
  condition: 'action == "write_file"'

# A specific admin reviews high-risk operations
- assert: review("admin@example.com")
  condition: "input.amount > 10000"

# A compliance agent reviews every published document
- assert: review("agent://compliance_officer")
  condition: 'action == "publish"'
```

## CEL Context

| Variable | Description |
|---|---|
| `context` / `c` | The task context |
| `input` / `i` | Capability middleware: the LLM's arguments, as transformed. Guardrail `before`: the arriving input |
| `output` / `o` | `after` steps only: the result, or the response, as transformed; `null` on a failure |
| `error` | `after` steps only: a failure's text, as transformed; `null` on a result |
| `action` | The capability action this step is running for; empty in a guardrail. `condition: 'action == "search"'` fires a step for one action of a multi-action tool |
| `task` | The current task: `task.id`, `task.namespace`, and `task.first_turn`, which is `true` while the task answers its first input. `condition: "task.first_turn"` runs a guardrail step only for the input that created the task. |
| `runtime` | Runtime metadata |
| `now()` | The current UTC time as an ISO 8601 string, read once per evaluation |
| `c.cap` | Shorthand for `context.capabilities` |

`c`, `i`, `o` and `c.cap` are aliases. They name the same values as `context`, `input`, `output` and `context.capabilities`, and a path written either way resolves and validates the same.

See [Task Context](task-context.md) and [CEL Reference](../reference/cel.md) for full variable documentation.

## What Middleware Produces

A step's effects are recorded on `context.middleware.<name>`, keyed by the capability's name as `context.capabilities.<name>` is:

```yaml
context:
  capabilities:
    create_agent:
      outputs: [{"id": "123", "name": "foo", "secret": "abc"}]   # always the original
  middleware:
    create_agent:
      transforms: [{"id": "123"}]     # one per invocation that had a transform
      answers: [{"id": "456"}]        # one per call answered early
```

`context.capabilities` records what a capability did, and MUST carry the original result whatever a transform replaced it with. `context.middleware` records what middleware produced. A guardrail's answer is not recorded here: it is the task's output.

To ask whether a capability has succeeded, test `count_successful > 0`, not `has()` (see [Task Context](task-context.md#capability-records)).

## Validation Rules

An implementation MUST refuse at save:

1. A step with both or neither of `assert` and `transform`.
2. A `deny_message` on a step that is not an `assert`.
3. An `on_error` value its position does not admit (see [Errors](#errors-on_error)).
4. An `assert` or `transform` that is not valid CEL, or that calls a capability the agent does not declare.
5. `answer()` anywhere other than as described in [Answering Early](#answering-early).
6. A `condition` or `deny_message` that calls a capability or waits, and a `deny_message` whose `{…}` tokens are not valid expressions.
7. A `transform` whose value is a `review()` call, and a literal reviewer that is not valid.
