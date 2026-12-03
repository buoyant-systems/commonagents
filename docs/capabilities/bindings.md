---
id: bindings
sidebar_position: 2
title: Bindings
description: "`{…}` templates on an agent capability that supply parameter values the model never sees."
---

# Bindings

Bindings are `{…}` templates on an agent's capability configuration that inject parameter values into capability calls deterministically. The model does not generate a bound parameter.

They enforce that sensitive or security-critical values (user IDs, account numbers, repository paths) always come from trusted task context rather than model output.

## Syntax

Bindings are declared in the `bindings` map of a [Capability](../resources/agent.md#capabilities) object on an agent:

```yaml
capabilities:
  github_file:
    bindings:
      owner: "{context.input[0].data.owner}"     # from agent parameters
      branch: "main"                             # a literal
  helpdesk:
    bindings:
      ticket_id: "{context.input[0].data.ticket_id}"
      customer_email: "{context.user.email}"
      labels: "{context.input[0].data.labels}"
      max_results: "50"
      note: "agent/{context.agent.name}/{now()}"
```

Each key names a parameter the capability takes: a parameter the tool declares at its root, on an action or on an event; a parameter a sub-agent declares; or one of the well-known keys `message` and `attachments`.

A value is a template. Each `{...}` token is a CEL expression evaluated against the [task context](task-context.md), and text outside a token is literal.

A binding carries a **type**:

- A value that is exactly one `{expression}` delivers that result with its type intact. `labels` above is a list.
- A value with literal text around a token, or more than one token, is composed and produces a string, as `note` above does. An implementation MUST NOT render a non-string result back into text.
- A value with no token is a **literal**, read as its parameter's type. For a `string` or `file` parameter it is the text as written. For any other type it is read as JSON, so `5`, `true` and `["a","b"]` bind a number, a boolean and a list. `max_results` above binds the number 50 where the parameter is declared `integer`. An implementation MUST refuse at save a literal that is not a value of its parameter's type, or that breaks one of the parameter's constraints.

## Evaluation

A bound parameter is removed from the schema the model is shown when the task is created. The model never sees it, and a model call that passes it MUST be refused, as a call passing an undeclared parameter is.

Binding values are evaluated on every call the model makes to the capability, after the capability's `before` steps have run. One evaluation reads the time once, so every `now()` in a call's bindings returns the same instant.

Every bound value is checked against its parameter's type and constraints, as any argument is ([Parameter Pipeline](../reference/parameters.md)). A binding that fails to evaluate, or whose value fails the check, is a **binding error**. It is an infrastructure error: the call is not made, the task fails its turn (see [Task Lifecycle](task-lifecycle.md#errored)), and the model never sees it. `guardrails.on_error` decides what the caller is told ([Middleware](middleware.md#a-failed-task)). A binding that reads a context key the task does not have, such as an input parameter that was never supplied, fails the same way.

## `require_binding`

Tools can declare that a parameter must always come from an agent binding. `require_binding` is a list of names on the parameters object, beside `required`:

```yaml
# In the tool manifest
parameters:
  type: object
  properties:
    user_id:
      type: string
      description: "The authenticated user's ID."
  required: ["user_id"]
  require_binding: ["user_id"]   # Agent MUST bind it; invalid config otherwise
```

`require_binding` is a save-time rule. Every name it lists MUST be a declared property. An implementation MUST refuse at save an agent that references the tool without a binding for each named parameter.

An agent's own `parameters` MAY declare `require_binding` too. A parent agent that delegates to it MUST then bind each named parameter, and the parent's model is not shown the list.

`require_binding` neither hides a parameter nor seals its action allow list entry; the binding does both. A parameter that `require_binding` does not name is hidden and sealed in the same way when the agent binds it.

## Bindings and awaited tasks

No binding applies to [`tasks.<handle>.reply`](awaited-tasks.md#giving-a-follow-up-input). A follow-up input takes only `message` and `attachments`, and none of the parameters a binding fills.

## How Bindings Scope Events

A tool's `receive.filter` expressions read its [action allow list](../reference/parameters.md#action-allow-list): the values recorded for each parameter name during the task. A binding **seals** its parameter's entry to the bound value, so the entry cannot grow from the model's action calls. The entry is sealed when the binding is first evaluated, on the model's first call to one of the tool's actions; until then it is empty. That page specifies how values are recorded and how filters read them.

```yaml
# Tool manifest (excerpt)
parameters:
  type: object
  properties:
    owner: { type: string, description: "The repository owner." }
    repo:  { type: string, description: "The repository name." }
  required: ["owner", "repo"]
  require_binding: ["owner", "repo"]

events:
  - name: comment
    message: "New comment: {event.payload.comment.body}"
    receive:
      webhook:
        filter: >
          event.payload.repository.owner.login in parameters.owner
          && event.payload.repository.name in parameters.repo

# Agent manifest
capabilities:
  github_pr:
    bindings:
      owner: "acme"      # hides 'owner' from the LLM and seals its allow list entry
      repo:  "website"   # hides 'repo' from the LLM and seals its allow list entry
```

Once the model first calls one of the tool's actions, the task receives `comment` events from `acme/website` only, and the scope cannot drift.

## CEL Context for Bindings

A binding expression can read:

| Root | Description |
|---|---|
| `context` | The [task context](task-context.md): `agent`, `user`, `llm`, `capabilities`, `input` and `output`. `context.middleware` is not available. |
| `runtime` | Runtime metadata |
| `now()` | The current UTC time as an ISO 8601 string |
| `connection.consents()` | The connections the task holds consent for, sorted |
| `mount.*` values | The implementation-defined mount values that tool templates read ([Mount](../resources/mount.md#additional-mount-values)). Present only when the agent's `mount` list is non-empty. |

A binding is evaluated in the task that makes the call. A binding on a delegation capability therefore reads the parent's `mount.*` values, and the child receives them as ordinary parameter values.

A binding cannot read `input`, `output`, `parameters` or `session`. It cannot wait, so `review()`, `wait()` and `wait_relative()` are not available. It cannot read a connection, so `connection('x')` and `connection.exists()` are not available. It cannot call the `mount.*()` functions. An implementation MUST refuse at save a binding that uses any of these. It MUST also refuse at save a binding that reads a `mount.*` value when the agent's `mount` list is empty.

An implementation MUST also refuse at save a `context.capabilities` path that names no capability the agent declares, and a `context.input[N].data.<key>` path whose key is neither a well-known key nor a parameter the agent declares.

```yaml
bindings:
  # From structured agent input parameters
  project_id: "{context.input[0].data.project_id}"

  # From the authenticated user
  user_id: "{context.user.id}"
  user_email: "{context.user.email}"

  # From a previous capability result
  branch_name: "{context.capabilities.git.create_branch.outputs[0].name}"

  # From agent metadata
  agent_name: "{context.agent.name}"

  # Literal values
  environment: "production"
  max_results: "50"
```

## Bindings and Middleware

Bindings apply only to the LLM's calls. A capability called from [middleware](middleware.md#calling-capabilities) receives exactly the arguments the expression passes.

## Example: Pinning a Sensitive Parameter

```yaml
# Agent manifest
capabilities:
  refund:
    bindings:
      # The customer_id is always sourced from the fetched ticket,
      # never from LLM output — preventing prompt injection attacks.
      customer_id: "{context.capabilities.helpdesk.fetch_ticket.outputs.last().customer_id}"
    before:
      - assert: "context.capabilities.helpdesk.fetch_ticket.count_successful > 0"
        deny_message: "Ticket must be fetched before issuing a refund."
```

The `before` step runs before the binding is evaluated, so the binding reads a ticket that has been fetched.
