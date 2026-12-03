---
id: cel
sidebar_position: 1
title: CEL Reference
description: CEL expressions, macros, and interpolation syntax used throughout the Common Agent Specification.
---

# CEL Reference

[Common Expression Language (CEL)](https://github.com/google/cel-spec) is used throughout the Common Agent Specification for middleware assertions, guardrails, bindings, transforms, and CEL tool expressions.

## Interpolation Syntax

Tool spec fields support `{expression}` interpolation. A template embeds CEL expressions in text:

```yaml
# In tool parameters / headers / URLs:
url: "{connection('github').base_url}/repos/{parameters.owner}/{parameters.repo}"
headers:
  Authorization: "Bearer {connection('github').service_auth().token}"
json:
  message: "Task completed by {agent.name}"
```

The roots a tool template can read are listed in [Tool: Runtime Backends](../resources/tool.md#runtime-backends). `{context.*}` and `now()` are not available in tool specs, and an implementation MUST refuse at save a tool that reads either. A value from the task context reaches a tool through a [binding](../capabilities/bindings.md).

Each token is evaluated on its own:

1. A value that is exactly one `{expression}` keeps the type the expression produced, where the field takes a typed value, as in a `json` body or a `query` value.
2. In a value composed of text and tokens, a string token is inserted as written, `null` is inserted as `"null"`, and any other value is inserted as JSON.
3. A token that fails to evaluate is an infrastructure error: the call is not made, the task fails its turn (see [Task Lifecycle](../capabilities/task-lifecycle.md#errored)), and the model never sees it. A tool that needs to refuse bad input should declare [parameter constraints](parameters.md), which the model is told about and can correct.
4. A connection the task holds no consent for makes the call wait for consent. A consented connection with no credential makes it wait for one. A `user_auth()` that needs the user to sign in makes it wait for the sign-in. The checks run in that order. A member the connection does not provide is a template error under rule 3.

## Templates and raw CEL

Two forms of expression are used, and each field takes one of them.

- **`{…}` templates** embed expressions in text: tool specs, agent prompts, capability bindings, middleware `deny_message`, and event `message` templates.
- **Raw CEL** is one whole expression: middleware `assert`, `transform` and `condition`, agent `exposes` values, the CEL tool `expression` field, and event `receive.filter` expressions.

### Standard CEL

CEL is a strongly-typed expression language. Common patterns:

```cel
# Boolean guards
context.user.id != ""
output.status_code >= 200 && output.status_code < 300
size(input.message) < 50000

# String operations
context.agent.name.startsWith("prod_")
context.user.email.endsWith("@example.com")

# Map/list access
context.input[0].data.ticket_id
context.capabilities.helpdesk.fetch_ticket.outputs[0].status

# Arithmetic
context.llm.tokens.total < 100000

# Ternary
context.user.email != "" ? context.user.email : "unknown"
```

### `last()` and `flatten()`

These functions are available in every CEL environment.

- `list.last()` returns the list's last element. An empty list is an evaluation error.
- `list.flatten()` returns the list with each element that is itself a list replaced by that list's elements, one level deep. Elements that are not lists are kept.

```cel
# Output from the latest invocation of a capability
c.cap.helpdesk.fetch_ticket.outputs.last()

# Every source from every search, as one list
context.capabilities.web_search.outputs.map(o, o.sources).flatten()
```

### `now()`

`now()` returns the current UTC time as an ISO 8601 string:

```cel
now()   # e.g. "2026-05-20T03:45:00Z"
```

It is a function, read once per evaluation. Every call in one evaluation returns the same instant, and an expression evaluated again after a wait returns the instant it read first. In a CEL tool expression it is the start of the turn. In a binding it is read once per call.

`now()` is available in middleware and guardrails (every field), CEL tool expressions, bindings, prompts and `exposes`. It is not available in tool specs, event filters or capability scripts.

### `c` and `c.cap`

`c` is an alias for `context`, and `c.cap` for `context.capabilities`, wherever `context` is available as a CEL variable in middleware, guardrails and CEL tools. An alias names the same value: a path written either way resolves and validates the same.

## Waiting

The following functions wait for something outside the task. The runtime MUST support them in middleware `assert` and `transform` steps, and in CEL tool expressions. They are not available anywhere else.

| Function | Waits for |
|---|---|
| `review()`, `review(reviewer)` | A reviewer's decision, which it returns |
| `wait(timestamp)` | An absolute UTC time, written in RFC 3339 |
| `wait_relative(duration)` | A duration, such as `"5m"` or `"1h30m"`, after the expression's anchor |
| `connection('x').consent()` | Consent for the connection `x` |

While an expression waits, the task holds. When the wait ends, the expression is evaluated again, and every call it has already answered returns its recorded answer.

1. Waits whose arguments do not depend on one another start together and are awaited concurrently. A wait whose argument depends on another starts when that one is answered.
2. In a CEL tool expression `wait_relative` counts from the start of the turn, and in middleware from the start of the pipeline. Because every wait shares one anchor, combined waits take the longest of their times, not the sum: `wait_relative("5m")` combined with `wait_relative("10m")` waits ten minutes.
3. A malformed `wait()` or `wait_relative()` argument is an evaluation error.

### `review(reviewer: str)`

`review()` and `review(reviewer)` hold the task until the reviewer approves or denies, and return the decision. They are specified in [Middleware: `review()`](../capabilities/middleware.md#review).

## Connection consent functions

These functions read or ask for the task's consented connections. They never resolve a credential. They are available in middleware `assert` and `transform` steps and in CEL tool expressions, and `connection.consents()` is also available in bindings.

| Function | Answers |
|---|---|
| `connection('x').consent()` | `true` at once when the task holds consent for `x`. Otherwise it waits for a decision, and answers `true` on a grant and `false` on a decline. |
| `connection.consents()` | The connections the task holds consent for, sorted |
| `connection.exists()` | The connections that have a usable credential for the responsible user, sorted. A failure to list them is an evaluation error. |

In these functions `connection('x')` is a name only. It is distinct from the `connection()` of tool specs, which resolves a credential and is available only there.

```cel
connection.consents().filter(x, x in connection.exists())   # usable now
```

## Mount I/O Functions (CEL Tool Expressions Only)

When an agent's `mount` list is non-empty, the following functions are available in CEL tool `expression` fields. They are **not** available in middleware, bindings, or guardrails. See [Mount](../resources/mount.md) for the full mount architecture.

Every reference these functions take or return is a URI whose scheme is the file's root — `"workspace://report.pdf"`, `"agent://skill.md"`, `"task://output.png"`. Because `//` opens a line comment in CEL, a reference MUST be written as a quoted string literal.

Every file argument also accepts the file record `{path, mimeType, sizeBytes, hash}` that a capability may answer with, and uses its `path`. Any other value is an error. A tool parameter declared `type: file` reaches the expression's `input` already in reference form. Where no storage is configured, each function is an error when it is called, not when the tool is saved.

### `mount.attach(ref: string) -> string`

Delivers the file's content into the model's context, resolved on the next request, and returns `ref`. Content is never fetched into the expression. Within a CEL tool, this is the only way to put a file's content in front of the model. A file that does not exist is an error that lists the files available.

Attachment is an effect of the call, as a write is:

1. It follows evaluation, not dataflow. A call the expression evaluates attaches even where its returned reference is discarded. A call it does not evaluate, such as one in an untaken branch or an operand a short-circuit skipped, attaches nothing.
2. Independent calls in one expression are raised together, so every element of `[mount.attach(a), mount.attach(b)]` attaches.
3. An attachment made before the expression waits stands, whether or not a later pass evaluates that call again.
4. An attachment stands if the expression fails afterwards, or if a `review()` it waits on is later rejected.

```yaml
execute:
  cel:
    expression: mount.attach("agent://_memory/" + input.key)
```

### `mount.stat(ref: string) -> map`

Returns the file record, `{path, mimeType, sizeBytes, hash}`, without showing the file to anyone. It has no side effect.

### `mount.write(ref: string, content: string) -> string`

Writes `content` — a string, and only a string — to `ref`, and returns `ref`.

```yaml
execute:
  cel:
    expression: mount.write("agent://_memory/" + input.key, input.value)
```

### `mount.copy(src: string, dst: string) -> string`

Copies a file server-side and returns `dst`. The two references MAY name different roots, which is how a file moves between mount scopes.

### `mount.list() -> list[string]`

Lists the agent's files as sorted reference URIs, across every enabled root. It has no side effect.

> **Note:** A reference with no scheme, or naming a root the agent did not enable, is an error naming the roots that are available. A remainder containing `../` is rejected.

## Additional functions

A runtime MAY provide functions beyond those defined here in CEL tool expressions, for example to read or convert documents in the mount. Such functions MUST follow the rules of the mount functions: they take and return references, and no file's bytes enter the expression. A manifest that uses one is portable only to runtimes that provide it.

## Capability Script Functions

The capability script is the most restricted CEL environment. The LLM writes it while the task runs, so it is **untrusted**. It can read no task context, runtime metadata or time, and it cannot wait.

Its surface is:

| Form | Calls |
|---|---|
| `<capability>(…)` | A capability whose receiver offers the model exactly one capability, such as a single-action tool |
| `<receiver>.<action>(…)` | One action of a tool that offers the model several, or any action that awaits a task |
| `<receiver>.send(…)` | A [delegation](../resources/agent.md#sub-agent-delegation) to a sub-agent |
| `tasks.<handle>.reply(…)`, `tasks.<handle>.copy_file(name)` | A task the script's task has [awaited](../capabilities/awaited-tasks.md) |
| `ext.Strings()`, `ext.Math()` | The standard CEL string and math extensions |

Model capabilities are not functions. They are used by the model directly and do not appear in the script.

Arguments are positional or a map. A single map argument is the arguments map. The *i*-th positional argument binds to the *i*-th parameter the model is shown, in the capability's declared order. A parameter the model passes that the capability does not declare, or that the agent binds, MUST be refused.

### Calls are values

A capability call in a script is a value. The call is made where the value is consumed: where the script reads a field of it, indexes it, compares it, passes it to another call, or returns it as the script's result.

1. Reading a call makes it. `audit.record({'p': path}).id` makes the call and reads its result.
2. The calls a script is built from MAY be written in any order.
3. The boolean operators `!`, `&&` and `||`, and the type conversions, test a value without reading it, so they do not make a call. A script that applies one to a call MUST fail at that point. A comparison does read the call, on either side of `==` or `!=`, `null` included.
4. A call built and never consumed MUST fail the script, naming the call.
5. The same call written twice MUST be refused, naming the call.
6. A receiver named and never called, such as `analyst` with no `send`, MUST be reported to the model.
7. Reading a receiver instead of calling it, such as `has(crm.error)`, MUST be refused where it is written.

A call that fails does not stop the script. Its value is the failure's text, which the model receives. A script that reads a field of that text errors, and the model receives the error.

When a script fails to compile, the runtime MAY try to repair it, for example by quoting unquoted map keys, and compile it again. Otherwise the compilation error is returned to the model so it can correct the script.

### File references

A file is referenced by its URI, as an ordinary quoted string. There is no function to call: the reference resolves at a capability parameter declared `type: file`, and nowhere else — the schema, never the value shape, decides what is a file.

The LLM sees a summary description of the file (e.g. `report.pdf (application/pdf, 1.2MB)`) rather than the binary content, so passing one to a capability lets a tool operate on the file without its bytes entering the conversation.

```cel
# Pass a file reference to a tool capability
post_attachment({"document": "workspace://reports/summary.pdf"})
```

## CEL Context Variables by Scope

| Variable / Function | `assert` / `transform` | `condition` | `exposes` | `deny_message` | CEL tool | Tool spec | Binding | Prompt | Capability script |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `context` | ✅ | ✅ | ✅ | ✅ | ✅ |  | ✅ | ✅ |  |
| `c`, `c.cap` | ✅ | ✅ |  | ✅ | ✅ |  |  |  |  |
| `input` / `i` | ✅ | ✅ |  | ✅ | ✅ |  |  |  |  |
| `output` / `o` | ✅ (after) | ✅ (after) |  | ✅ (after) |  |  |  |  |  |
| `error` | ✅ (after) | ✅ (after) |  | ✅ (after) |  |  |  |  |  |
| `action` | ✅ | ✅ |  | ✅ | ✅ |  |  |  |  |
| `task` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |  |  |  |
| `runtime` | ✅ | ✅ |  | ✅ | ✅ | ✅ | ✅ | ✅ |  |
| `parameters`, `agent` |  |  |  |  |  | ✅ |  |  |  |
| `session` |  |  |  |  |  | ✅ |  |  |  |
| `{mount.*}` values |  |  |  |  |  | ✅ | ✅ |  |  |
| `connection()` credentials |  |  |  |  |  | ✅ |  |  |  |
| `now()` | ✅ | ✅ | ✅ | ✅ | ✅ |  | ✅ | ✅ |  |
| `last()`, `flatten()` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `review()`, `wait()`, `wait_relative()` | ✅ |  |  |  | ✅ |  |  |  |  |
| `connection('x').consent()`, `connection.exists()` | ✅ |  |  |  | ✅ |  |  |  |  |
| `connection.consents()` | ✅ |  |  |  | ✅ |  | ✅ |  |  |
| `mount.*()` functions |  |  |  |  | ✅ |  |  |  |  |
| `<capability>(…)` | ✅ |  |  |  |  |  |  |  | ✅ |
| `tasks.<handle>.*` |  |  |  |  |  |  |  |  | ✅ |
| `answer()` | ✅ (before) |  |  |  |  |  |  |  |  |

In middleware, `input` is the capability's arguments or, in a guardrail `before`, the arriving input; `action` is empty in a guardrail. An `exposes` expression is evaluated when an output commits.

## Deny Message Interpolation

`deny_message` fields on middleware `assert` steps use `{expression}` interpolation (not raw CEL):

```yaml
- assert: "output.rows > 0"
  deny_message: "Query returned no results for filter: {input.filter}"
```

A `deny_message` can read `context`, `input`, `output`, `error`, `action`, `task`, `runtime` and `now()`. `output` and `error` hold values only in `after` steps: `{output}` is the current result, and `{error}` a failure's text where `on_error: after` sent one there. A `deny_message` cannot call a capability or wait. One that cannot be rendered falls back to the default message.

## Compile-Time Validation

An implementation MUST validate CEL expressions when a resource is saved, against the environment each field is evaluated in. An expression that reads an undeclared variable or calls an undeclared function MUST be refused, with a message that says why.

Validation reads the expression's checked syntax tree, never its text. A path inside a string literal is not a path, and a key the expression computes names nothing until it is evaluated, so neither is checked at save.

A binding's `context.capabilities` path MUST name a capability the agent declares, and is written with the action: `context.capabilities.github_pr.create_pr`. A model capability, such as `web_search`, is written by its name alone. A computed key is resolved when the expression runs, and fails there if it names no capability.

## Resolving the task context

An implementation SHOULD produce only the parts of the task context an expression reads. Once read, a part SHOULD be kept as it was first read and replayed when the expression is evaluated again after a wait, so that an expression resumed later reads the values it read before it waited.
