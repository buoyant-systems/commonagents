---
id: cel
sidebar_position: 1
title: CEL Reference
description: CEL expressions, macros, and interpolation syntax used throughout the Common Agent Specification.
---

# CEL Reference

[Common Expression Language (CEL)](https://github.com/google/cel-spec) is used throughout the Common Agent Specification for middleware assertions, guardrails, bindings, transforms, and CEL tool expressions.

## Interpolation Syntax

Tool spec fields support `{expression}` interpolation for embedding values into strings. This is NOT raw CEL — it is a lightweight template syntax:

```yaml
# In tool parameters / headers / URLs:
url: "{connection('github').base_url}/repos/{parameters.owner}/{parameters.repo}"
headers:
  Authorization: "Bearer {connection('github').service_auth().token}"
body:
  message: "Task completed by {context.agent.name}"
```

Interpolation roots available in tool specs:

| Root | Description |
|---|---|
| `{parameters.<key>}` | LLM-provided or binding-provided parameters |
| `{connection('<provider>').<key>}` | A non-secret field of a named provider connection. See [Connections](parameters.md#connections). |
| `{connection('<provider>').user_auth(scopes?).token}` | A credential for the user responsible for the task — the tool acts as them. The runtime injects the identity; the author never passes one. |
| `{connection('<provider>').service_auth(selector?).token}` | A credential for the deployment's own machine identity, optionally selecting one target resource. Both accessors also expose the connection's named public and secret fields. |
| `{session.<key>}` | Session state (stateful_session runtimes only) |
| `{mount.<key>}` | Implementation-defined mount values. This specification defines none; see [Mount](../resources/mount.md). Present only when the agent's `mount` list is non-empty. |
| `{context.<path>}` | Task context fields |

## CEL Expressions

Full CEL expressions are used in:
- Middleware `assert` and `transform` fields
- Middleware `condition` field (filter gate)
- Capability `bindings` values
- Agent `guardrails` steps
- CEL tool `expression` field
- Agent `exposes` values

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
context.capabilities.zendesk.fetch_ticket.outputs[0].status

# Arithmetic
context.llm.tokens.total < 100000

# Ternary
context.user.email != "" ? context.user.email : "unknown"
```

### `last()`

`list.last()` returns the list's last element, available in every CEL environment. An empty list is an evaluation error.

```cel
# Output from the latest invocation of a capability
c.cap.zendesk.fetch_ticket.outputs.last()
```

### `now` variable

The `now` variable is a UTC ISO 8601 timestamp string available in all middleware and CEL tool expressions:

```cel
now   # e.g. "2026-05-20T03:45:00Z"
```

## Async Macros

The runtime MUST support the following macros in middleware `assert` and `transform` steps, and in CEL tool expressions:

### `review(user: str)`

Pauses execution and requires the specified user to approve or deny the action. The task is suspended until the review completes.

```yaml
# Require the task owner to review before a write capability executes
- assert: review(context.user.id)
  condition: 'action == "write_file"'

# Require a specific admin to review high-risk operations
- assert: review("admin@example.com")
  condition: "input.amount > 10000"
```

## Mount I/O Functions (CEL Tool Expressions Only)

When an agent's `mount` list is non-empty, the following functions are available in CEL tool `expression` fields. They are **not** available in middleware, bindings, or guardrails. See [Mount](../resources/mount.md) for the full mount architecture.

Every reference these functions take or return is a URI whose scheme is the file's root — `"workspace://report.pdf"`, `"agent://skill.md"`, `"task://output.png"`. Because `//` opens a line comment in CEL, a reference MUST be written as a quoted string literal.

Each function names the operation it performs. Nothing about a value decides what happens to it, so what a tool can do to a file is read off its expression rather than traced through its dataflow.

### `mount.attach(ref: string) -> string`

Delivers the file's content into the model's context, resolved on the next request, and returns `ref`. Content is never fetched into the expression. This is the ONLY way a file's content reaches the model.

Attachment is an effect of the call, as a write is: an evaluated call attaches even where its returned reference is discarded, and a call the expression does not evaluate — an untaken branch, or an operand a short-circuit skipped — attaches nothing.

```yaml
execute:
  cel:
    expression: mount.attach("agent://_memory/" + input.key)
```

### `mount.stat(ref: string) -> handle`

Returns what the mount knows about a file (`{file, mime_type, size_bytes, hash}`) without showing it to anyone.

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

Lists the agent's files as sorted reference URIs, across every enabled root.

> **Note:** A reference with no scheme, or naming a root the agent did not enable, is an error naming the roots that are available. A remainder containing `../` is rejected.

## LLM Capability Script Functions

The LLM capability script is the most restricted CEL environment — it is authored by the LLM at runtime and is **untrusted**. The only functions available to the LLM are the agent's declared capabilities and model_capabilities. The exact schema of how these are exposed is left to the implementation.


### File references

A file is referenced by its URI, as an ordinary quoted string. There is no function to call: the reference resolves at a capability parameter declared `type: file`, and nowhere else — the schema, never the value shape, decides what is a file.

The LLM sees a summary description of the file (e.g. `report.pdf (application/pdf, 1.2MB)`) rather than the binary content, so passing one to a capability lets a tool operate on the file without its bytes entering the conversation.

```cel
# Pass a file reference to a tool capability
post_attachment({"document": "workspace://reports/summary.pdf"})
```

## CEL Context Variables by Scope

| Variable / Function | Middleware | Guardrail | CEL tool | Binding | LLM script |
|---|---|---|---|---|---|
| `context` / `c` | ✅ | ✅ | ✅ | ✅ | |
| `input` / `i` | ✅ (before+after) | ✅ (before) | ✅ | | |
| `output` / `o` | ✅ (after) | ✅ (after) | | | |
| `action` | ✅ | ✅ (empty) | | | |
| `now` | ✅ | ✅ | ✅ | | |
| `c.cap` | ✅ | ✅ | ✅ | ✅ | |
| `review()` | ✅ | ✅ | ✅ | | |
| `mount.attach()` | | | ✅ | | |
| `mount.stat()` | | | ✅ | | |
| `mount.write()` | | | ✅ | | |
| `mount.copy()` | | | ✅ | | |
| `mount.list()` | | | ✅ | | |
| `<capability>()` | ✅ | ✅ | | | ✅ |
| `answer()` | ✅ (before) | ✅ (before) | | | |

`connection()` is absent from every column: it belongs to tool execution templates alone, and is not available in any of these environments.

## Deny Message Interpolation

`deny_message` fields on middleware `assert` steps use `{expression}` interpolation (not raw CEL):

```yaml
- assert: "output.rows > 0"
  deny_message: "Query returned no results for filter: {input.filter}"
```

Available in `after` steps: `{output}` references the current tool result.
Available in `before` steps: `{output}` is not available.

