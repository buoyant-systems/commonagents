---
id: parameters
sidebar_position: 2
title: Parameter Pipeline
description: How values reach a tool capability — parameters from bindings and LLM generation, configuration and credentials from connections — and how those values control event routing.
---

# Parameter Pipeline

How values reach a tool capability at execution time, and how those values control event routing.

Two independent surfaces supply a capability:

| Surface | Declared in the manifest | Supplied by | Model-visible |
|---|---|---|---|
| **Parameters** | Yes — `parameters` schemas on the tool, its actions and its events | LLM generation, or an agent binding evaluated against task context | Yes, unless bound |
| **Connections** | No — a provider is *named* at the point of use, never declared | The runtime, which resolves the named provider into configuration and credentials | Never |

A tool manifest is portable because it carries no secrets and no deployment-specific configuration: it names a provider and reads what it needs off whatever the runtime resolves that name to.

## Parameter Hierarchy

A tool has three levels of parameters, each with distinct scope:

| Level | Field | Scope |
|---|---|---|
| **Root** | `tool.parameters` | Every action (in `execute` interpolation) and every event (in `receive.filter`). Only parameters that apply across the whole tool belong here. |
| **Per-action** | `action.parameters` | Specific to one action — additional inputs the LLM provides when invoking that action. |
| **Per-event** | `event.parameters` | Specific to one event — additional filter inputs scoped to that event's `receive.filter`. |

All three levels share a single **allow list namespace** keyed by parameter name. See [Action Allow List](#action-allow-list) below.

## ParameterSchema

All three levels use the same schema format, and so does an agent's `parameters`:

```yaml
type: object                   # optional; when present it MUST be object
properties:
  <name>:
    type: string | integer | number | boolean | object | array | file   # required
    description: str | None    # required when a template references the parameter
    default: any | None        # used when nothing else supplies a value
    enum: list[str] | None     # string only
    pattern: str | None        # string only; an RE2 regular expression
    min_length: int | None     # string only; in characters
    max_length: int | None     # string only; in characters
    starts_with: str | None    # string only
    ends_with: str | None      # string only
    minimum: number | None     # integer and number only; inclusive
    maximum: number | None     # integer and number only; inclusive
    items: <schema> | None     # required on type: array, refused on any other type
required: list[str] | None          # names that MUST have a value
require_binding: list[str] | None   # names the referencing agent MUST bind
```

`required` and `require_binding` sit on the object; everything else sits on the property.

Every name in either list MUST be declared in `properties`; a schema naming one that is not MUST be refused.

`items` describes one element of an array, and is itself a property schema. It MAY be an array with its own `items`, at most four levels deep.

### Type checking

Every value a parameter receives is checked against its `type` before any template runs:

| Type | Accepts |
|---|---|
| `string` | A string. |
| `integer` | A finite number with no fractional part. `5.0` is an integer. |
| `number` | A finite number. |
| `boolean` | `true` or `false`. |
| `array` | A list. Each element is checked against `items`. |
| `object` | A map. Its members are not checked. |
| `file` | A file reference or a file record (see [`type: file`](#type-file)). |

1. Null passes every type. Whether a value must be present is `required`'s rule, not the type's.
2. A quoted number, such as `"5"`, is a string. It does not satisfy `integer` or `number`.
3. `integer` and `number` values are compared with `minimum` and `maximum` exactly, so a large integer is never rounded into or out of range.

### Value constraints

A property MAY constrain its value:

| Constraint | Applies to | Rule |
|---|---|---|
| `enum` | `string` | The value MUST equal one of the listed strings exactly. |
| `pattern` | `string` | The value MUST match this RE2 regular expression. It matches anywhere in the value unless it is anchored with `^` and `$`. |
| `min_length`, `max_length` | `string` | The fewest and the most characters the value may have. Characters are counted, not bytes. |
| `starts_with`, `ends_with` | `string` | A prefix or a suffix the value MUST have. |
| `minimum`, `maximum` | `integer`, `number` | The smallest and the largest value allowed, inclusive. Both MUST be finite. |

On an array's `items`, the type and the constraints apply to each element.

### Save-time rules

A schema MUST be refused when:

- a property has no `type`, or a type not listed above;
- the schema object declares a `type` other than `object`;
- a constraint is declared on a type it does not apply to;
- `pattern` is not a valid RE2 expression;
- `min_length` or `max_length` is negative, or `min_length` is greater than `max_length`;
- `minimum` or `maximum` is not finite, or `minimum` is greater than `maximum`;
- `default` is not a value of the property's type that meets its constraints;
- a property of `type: array` has no `items`, or a property of any other type has one;
- `items` nests more than four levels deep;
- `required` or `require_binding` names a property that `properties` does not declare.

A tool MUST also be refused when an action declares a parameter with the same name as a root parameter, and when a template references a parameter that is not declared or has no `description`.

## Where a value comes from

A parameter the agent binds is resolved from task context and removed from the schema the model is shown, so the model never writes it and cannot override it. The model writes every other parameter the tool declares.

Each declared parameter takes the first of these that applies:

1. the agent's **binding**, or the value the model wrote — never both, because a bound parameter is not shown to the model;
2. the property's **`default`**, if it declares one — whether or not the parameter is required;
3. an **error** naming the parameter, if `required` names it;
4. **null**.

`required` says the capability cannot run without a value, whichever source provides it. A binding and a default each satisfy it, and a parameter both bound and required can never be missing.

Bindings apply only to the LLM's calls: a capability called from middleware receives exactly the arguments the expression passes.

### Required vs Optional

`required` and `default` are separate statements: a default says what to use when nothing supplies a value, `required` says whether anything must.

Every declared parameter is present at interpolation, null where nothing supplied it. A reference to an undeclared parameter MUST be refused. How a null renders depends on the field: a `stateless_http` query parameter is omitted, and a composed value renders it as `null` ([Tool Runtimes](../resources/tool-runtimes.md#stateless_http)).

### `require_binding`

`require_binding` lists the parameters a referencing agent MUST bind. It is a save-time rule, not a value source. An implementation MUST refuse at save an agent that references this tool without a binding for a named parameter. A name may appear in both `required` and `require_binding`, or in either alone. See [Bindings](../capabilities/bindings.md) for what a binding does to a parameter.

## Where a violation goes

A value that is not of its parameter's type, or breaks one of its constraints, is reported to whoever can fix it:

| The bad value came from | It is reported as |
|---|---|
| The model | An invalid argument, refused back to the model. Nothing is sent. |
| A capability's `before` step that transformed the arguments | An invalid argument, refused back to the model. Nothing is sent. |
| A call a middleware step makes | An error of that step, handled by the step's `on_error`. |
| A literal binding | Refused when the agent is saved. |
| An expression binding | A binding error, which is an infrastructure error: the call is not made, the task fails its turn (see [Task Lifecycle](../capabilities/task-lifecycle.md#errored)), and the model never sees it. |

The model's call is also refused as an invalid argument when it passes a bound parameter, or one the capability does not declare. An agent's task input meets the same type and constraint checks against the agent's own `parameters`.

A template that fails is an infrastructure error: the call is not made, the task fails its turn (see [Task Lifecycle](../capabilities/task-lifecycle.md#errored)), and the model never sees it ([Tool](../resources/tool.md#runtime-backends)). Declare constraints so that a bad value is refused as an invalid argument, which the model can correct, before any template runs.

## What the model is shown

The model is shown each action's parameters as a JSON Schema, without the parameters the agent binds. A `required` name the model is not shown is left out of the list.

1. Each property carries its `type`, `description`, `enum` and `items`.
2. Its constraints are shown under JSON Schema's names where JSON Schema has them — `pattern`, `minLength`, `maxLength`, `minimum`, `maximum` — and as `startsWith` and `endsWith` otherwise.
3. A `file` parameter is shown as `type: string`.
4. `default` is not shown.

## Binding types

A binding fills a parameter with a value of the parameter's type ([Bindings](../capabilities/bindings.md)):

1. A value that is one whole `{expression}` delivers the expression's result with its type intact: a list stays a list, and a number stays a number.
2. A value that mixes literal text with a token, or holds more than one token, composes a string.
3. A literal, with no token, is read as the parameter's type. A `string` or `file` parameter takes the text as written. Any other type reads the text as JSON, so `5`, `true` and `["a","b"]` bind a number, a boolean and a list. A whole number that fits a signed 64-bit integer becomes an integer however it is written: `5`, `5.0` and `5e0` are the same value.
4. A literal that is not a value of its parameter's type, or that breaks one of its constraints, MUST be refused when the agent is saved.

Every bound value, literal or not, is then checked as in [Type checking](#type-checking).

## `type: file`

A `type: file` parameter takes a file in the agent's [mount](../resources/mount.md). Its value is a reference in the `{root}://{name}` form, or the file record a capability answers with ([Tool](../resources/tool.md#answering-with-a-file)). The runtime converts either form to the reference before the capability runs.

1. Resolution is lexical. The runtime checks that the reference names a mount scope, not that the file exists. A parameter naming a destination is therefore declared `type: file` as well.
2. An array whose `items` is `type: file` is a list of files. Each element is resolved in the same way.
3. A `file` parameter cannot declare `enum`.
4. A parameter of any other type is never read as a file, whatever its value looks like.
5. A tool with a `type: file` parameter needs an agent with a non-empty mount ([Mount](../resources/mount.md)).

## Connections are not a parameter source

A connection is a separate surface a template reads at the point of use, so its value never becomes an argument. See [Connections](#connections).

## Action Allow List

The allow list is kept per tool, per task, and keyed by parameter name. It is a flat namespace: root, per-action and per-event parameters that share a name share one entry.

**Recording.**
- Values are recorded when a call to one of the tool's actions has been made and has returned a Result or a Failure. A call that is not made records nothing: one refused as an invalid argument, one held on a Wait, one stopped by an infrastructure error, and one that fails before it is made, such as a call whose session the remote would not open.
- Each argument of the call whose value is a string is added to its parameter's entry, including a value its `default` supplied. A value of any other type, including a list of strings, is not recorded.
- An entry accumulates values over the task.

**Sealing.**
- A parameter with an agent binding has its entry sealed to the binding's value when the binding is first evaluated, on the model's first call to one of the tool's actions. Until then the entry is empty. The runtime MUST NOT add to a sealed entry.
- A sealed entry holds the binding's value as text. A binding that produces a list or a map seals text that no payload value will match, so bind a string for any parameter a filter reads.

**Filters.**
- In a `receive.filter`, `parameters.X` is the list of strings in X's entry. Test membership with `in` or `.exists()`, as in `event.payload.assignee.login in parameters.assignee`.
- A filter that reads a parameter whose entry is empty fails to evaluate.
- An event is discarded when its filter is false, fails to evaluate, or does not produce a boolean. A discarded event is not buffered or replayed. An empty filter passes every event.

**Shared names.** A per-action parameter and a per-event parameter with the same name are one allow list entry. A tool links an action's input to an event's filter by giving the two parameters one name.

## Interpolation

After parameters are resolved, their values are interpolated into the tool's template fields with `{…}` tokens. The roots, the typing rules and the failure rules are listed in [Tool](../resources/tool.md#runtime-backends), and the expression language in the [CEL Reference](cel.md).

```yaml
# parameters.owner, parameters.repo and parameters.path are resolved from the LLM or a binding;
# the host and the credential are read off the named connection.
url: "{connection('github').base_url}/repos/{parameters.owner}/{parameters.repo}/contents/{parameters.path}"
headers:
  Authorization: "Bearer {connection('github').service_auth().token}"
```

A token that is a field's whole value keeps its type where the field takes typed values, such as a `json` value or a `query` value. Elsewhere the result is a string, and a null renders as `null`. A template that fails is an infrastructure error: the call is not made, the task fails its turn (see [Task Lifecycle](../capabilities/task-lifecycle.md#errored)), and the model never sees it. Refuse bad argument values with [value constraints](#value-constraints) instead.

Event `message` templates use `{event.payload.*}` interpolation, which reads the raw inbound payload.

## Connections

A **connection** is a named provider a tool reads configuration and credentials from. `connection('github')` names a provider; the manifest never says which credential answers that name, who owns it, or how it is stored. Resolution happens at execution time, and what it resolves to is implementation-defined.

A tool may take any value as a parameter, secrets included, but a connection is the preferred mechanism for every secret a tool needs. A connection resolves when it is used, so it can mint a credential — refresh an OAuth token, sign a JWT, exchange a federated identity — instead of replaying one fixed when the agent was configured.

`connection('<provider>')` returns the connection's **public value**: its non-secret fields and nothing else. Read a field directly off it:

```yaml
stateless_http:
  base_url: "{connection('acme').base_url}"
  headers:
    X-Project: "{connection('acme').project_id}"
```

The public value never carries a credential. Credentials come only from its two member accessors, both of which return a value carrying `token` — the bearer token — alongside the connection's named public and secret fields:

| Accessor | The tool acts as | Argument |
|---|---|---|
| `.user_auth(scopes?)` | The task's responsible user | An optional list of scopes the call needs |
| `.service_auth(selector?)` | The runtime's own machine identity | An optional provider-specific selector naming the target resource (an installation, tenant or organisation) |

- Acting as the user — `"Bearer {connection('google').user_auth().token}"`
- Acting as the user, narrowed to the scopes this call needs — `"Bearer {connection('google').user_auth(['drive.readonly']).token}"`
- Acting as the runtime's machine identity, against one installation — `"Bearer {connection('github_app').service_auth('acme-eng').token}"`
- A named secret field rather than the bearer token — `"{connection('github').service_auth().webhook_secret}"`

### Rules

1. **A connection is never declared in a manifest.** There is no schema to write and no value to fill in. Which credential answers a provider name, at which scope, who may add it, and how it is rotated are all implementation-defined.
2. **A connection name** is a lower-case letter followed by up to 62 lower-case letters, digits, `_` or `-`: `^[a-z][a-z0-9_-]{0,62}$`. A name SHOULD be written as a literal. Only a literal name can be read from a tool before it runs; a computed name is known only when the call is made.
3. **`.user_auth()` has no user identity argument.** It takes an optional scope list and nothing else, and the runtime supplies the identity of the task's responsible user. Neither the manifest nor a value the model produced can select whose credential a call uses.
4. **`connection()` and its accessors are confined to tool templates** — the `execute` blocks, the top-level runtime blocks, and an event's webhook `secret`. They MUST NOT be available in agent prompts, bindings, middleware expressions, guardrails, or LLM-authored capability scripts. Within a tool:
   - `mcp.url` accepts only `connection()` tokens.
   - `sign_with` and `cluster.connection` name a connection in a literal field, not in a template.
   - A webhook `secret` cannot use `.user_auth()` ([Tool](../resources/tool.md#events)).

   Middleware expressions and CEL tools have a separate `connection('x')` that is a name only. It asks for and reports consent — `connection('x').consent()`, `connection.consents()`, `connection.exists()` — and never resolves a credential ([CEL Reference](cel.md)). A binding may read `connection.consents()`.
5. **Resolution failure MUST NOT degrade into an unauthenticated call.** The capability does not execute, and the outcome depends on what is missing:
   - A connection the task holds no consent for holds the call on a consent Wait. Consent is checked before any credential is looked up.
   - A connection that no credential answers holds the call on a credential Wait until one is added.
   - A `.user_auth()` with no usable grant from the user, or a grant lacking a scope the call needs, holds the call on a sign-in Wait. Externally a waiting task is [`phase: processing`](../capabilities/task-status.md), and a sign-in is raised as a `user_authorisation_required` notification.
   - An accessor the credential cannot serve, such as `.user_auth()` on an API key, is a template error. It is an infrastructure error: the call is not made, the task fails its turn (see [Task Lifecycle](../capabilities/task-lifecycle.md#errored)), and the model never sees it.

### Selecting with `service_auth`

`.service_auth()` takes at most one argument, a string. It applies where a connection resolves to a credential that acts through several delegations, such as the installations of an application, each with a label.

1. The selector names one delegation by its label, compared case-insensitively.
2. Without a selector, the only delegation is used.
3. No delegation, several delegations and no selector, or a selector that names none the task may use, holds the call on a credential Wait.
4. A selector on a credential that has no delegations is a template error.

### Scopes

`.user_auth(scopes)` names the scopes the call needs. Where it names none, the credential's own configured scopes apply. A stored grant that lacks a needed scope holds the call on a sign-in Wait for those scopes. A server's `403 insufficient_scope` challenge adds the challenged scopes ([Credential challenges](../resources/tool-runtimes.md#credential-challenges)).

### Audience

A credential MAY declare an **audience**: a list of URL prefixes its tokens may be sent to.

1. Scheme and host match exactly. The path matches by whole segments, so `https://api.example.com/v2` matches `/v2/charges` but not `/v2beta`. The host MAY start with one `*.` wildcard label.
2. The runtime checks the final URL of every request against the audience of every credential the request carries, after interpolation and before sending. It checks each request when a call makes several. A redirect carries a token only within its scope ([Redirects](../resources/tool-runtimes.md#redirects)).
3. A request outside an audience is not sent. It is a Failure naming the credential and the host.
4. A credential with no audience is not restricted, except on a redirect, which carries its tokens only to the original request's host and its subdomains.
5. `python` and `kubernetes_job` pass values to code that can send them anywhere, so they cannot enforce an audience. A call on either runtime that would place a token from a credential with an audience is an infrastructure error: the call is not made, the task fails its turn (see [Task Lifecycle](../capabilities/task-lifecycle.md#errored)), and the model never sees it. A credential the runtime uses for its own requests, such as a `kubernetes_job` `cluster.connection`, is checked on each of those requests instead.
6. `{runtime.user_auth().token}` has the runtime's own API root as its audience.

### Choosing a mechanism

| The value is | Where it comes from |
|---|---|
| An API key or bearer token | `{connection('p').service_auth().token}` |
| A token scoped to the person the agent is acting for | `{connection('p').user_auth().token}` |
| A request signature, for a service that authenticates each request itself | `sign_with: p` on the tool's `stateless_http` block |
| A call to the runtime's own API, as the person the agent is acting for | `{runtime.user_auth().token}`, sent under `{runtime.api_root}` |
| Non-secret provider config — base URL, project, region, tenant | A public field: `{connection('p').base_url}` |
| A shared secret that is not the bearer token, e.g. a webhook HMAC key | A named secret field: `{connection('p').service_auth().webhook_secret}` |
| A fact about the calling user that the tool needs — their id, their email | A parameter bound to `{context.user.id}` or `{context.user.email}` |
| Structured input from the caller | The agent's `parameters` schema, bound via `{context.input[0].data.<key>}` |
| Something the model should reason about | A plain parameter, LLM-generated |

A binding to `context.user` passes the user's id to the tool as data. It does not change whose credential `.user_auth()` returns.

## Pipeline Example

```yaml
# Tool manifest
kind: "commonagents.info/v1/tool"
name: github_issues
description: "Opens GitHub issues and reports when one is assigned."

parameters:
  type: object
  properties:
    # Root: applies to all actions + all events
    owner:
      type: string
      description: "The repository owner."
    repo:
      type: string
      description: "The repository name."
  required: ["owner", "repo"]
  require_binding: ["owner", "repo"]    # an agent without these bindings is refused at save

stateless_http:
  base_url: "https://api.github.com"
  headers:
    # Resolved per execution; never declared, never model-visible
    Authorization: "Bearer {connection('github').service_auth().token}"

actions:
  - name: create_issue
    description: "Opens an issue and assigns it."
    parameters:
      properties:
        title:
          type: string
          description: "The issue title."
          min_length: 1
        # Per-action: LLM provides this; also populates allow list for 'assignee'
        assignee:
          type: string
          description: "GitHub login of the assignee."
          pattern: "^[A-Za-z0-9-]+$"
      required: ["title", "assignee"]
    execute:
      stateless_http:
        method: POST
        url: "/repos/{parameters.owner}/{parameters.repo}/issues"
        json:
          title: "{parameters.title}"
          assignees: ["{parameters.assignee}"]

events:
  - name: issue_assigned
    description: "An issue in the repository was assigned."
    message: "Issue #{event.payload.issue.number} was assigned to {event.payload.assignee.login}."
    parameters:
      properties:
        # Per-event: shares the 'assignee' allow list entry with create_issue
        # Events only route for assignees the LLM has previously specified
        assignee:
          type: string
    receive:
      webhook:
        secret: "{connection('github').service_auth().webhook_secret}"
        filter: >
          event.payload.action == 'assigned'
          && event.payload.repository.owner.login in parameters.owner
          && event.payload.repository.name in parameters.repo
          && event.payload.assignee.login in parameters.assignee

# Agent manifest (excerpt)
parameters:
  type: object
  properties:
    owner: { type: string, description: "The repository owner." }
    repo:  { type: string, description: "The repository name." }
  required: ["owner", "repo"]
capabilities:
  github_issues:
    bindings:
      owner: "{context.input[0].data.owner}"   # sealed — allow list entry cannot grow
      repo: "{context.input[0].data.repo}"
      # assignee: not bound → starts empty; grows as LLM calls create_issue
```

Execution flow for this example:
1. The task is created with `owner` and `repo` in its first input. Every allow list entry is empty, so `issue_assigned` events are **discarded**.
2. The LLM calls `create_issue` with `assignee: "alice"`. The bindings are evaluated, and the `owner` and `repo` entries are sealed to the input's values. When the call returns, its string arguments are recorded, and the `assignee` entry becomes `["alice"]`.
3. The `github` connection resolves when the request is built. Nothing about it appears in the LLM-facing schema, and no agent configuration references it.
4. `issue_assigned` events for Alice in this repository now route, once their signature verifies against the resolved webhook secret. Events for other assignees or other repositories are **discarded**.
5. The LLM calls `create_issue` with `assignee: "bob"`. The `assignee` entry becomes `["alice", "bob"]`, and events for either now route. The `owner` and `repo` entries stay sealed.
6. An `assignee` value that does not match the declared `pattern`, such as `"alice smith"`, is refused back to the LLM as an invalid argument. Nothing is sent, and the allow list does not change.
