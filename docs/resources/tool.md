---
id: tool
sidebar_position: 2
title: Tool
description: Full specification of the Tool manifest format for the Common Agent Specification.
---

# Tool

A tool declares one or more executable actions and the execution backend that powers each one — it is the mechanism through which an agent interacts with external systems. A tool may also declare inbound events: signals from external platforms that resume a task when they arrive.

A tool is defined by a YAML file with the following schema:

```yaml
kind: "commonagents.info/v1/tool"
name: str
description: str
image_url: str | None       # an icon for display; no effect on execution

synchronous: bool           # default: false

parameters: JSON_SCHEMA | None

actions:
  - name: str
    description: str
    parameters: JSON_SCHEMA | None
    await: "task" | None        # the call's result is a task's reply, not the response
    execute:                    # exactly one runtime
      cel: object | None
      stateless_http: object | None
      stateful_session: object | None
      mcp: object | None
      kubernetes_job: object | None
      python: object | None
      classifier: object | None
    output:                     # optional; see Tool Runtimes, Output routing
      context: dict[str, str] | None   # name -> JMESPath; stored on the task context
      llm: dict[str, str] | None       # name -> JMESPath; what the model is given

events:
  - name: str
    description: str | None
    message: str                # {event.payload.*} template
    parameters: JSON_SCHEMA | None
    receive:                    # exactly one
      webhook:
        filter: CEL | None
        secret: str | None      # {expression} resolving to the HMAC secret
      subscription:             # reserved
        filter: CEL | None
      poll:                     # reserved
        filter: CEL | None

# Optional top-level runtime blocks, shared by the tool's actions
stateless_http: object | None
stateful_session: object | None
mcp: object | None
kubernetes_job: object | None
```

## Fields

### Identity

1. **`kind`** — Identifies this manifest as a Tool. Must be `"commonagents.info/v1/tool"`.
2. **`name`** — Identifies the tool. A name identifies one resource and follows the name form (see [Concepts](../concepts.md#references-and-versions)).
3. **`description`** — Describes the tool's purpose. It is required, and a tool without one MUST be refused.
4. **`image_url`** — Optional. The URL of an icon an implementation MAY show for the tool. It has no effect on execution.

### Execution Mode

5. **`synchronous`** — Controls action execution mode. When `true`, actions execute synchronously. When `false` or absent (default), the runtime may execute actions asynchronously and yield the task while waiting for results.

### Parameters

6. **`parameters`** — When present, defines parameters shared by every action **and** every event. Root parameters are available as `parameters.*` in every event's `receive.filter`. The schema dialect is specified in [Parameter Pipeline](../reference/parameters.md#parameterschema). In summary:

   - Every property declares a `type`: `string`, `integer`, `number`, `boolean`, `array`, `object` or `file`.
   - A property MAY constrain its value: `enum`, `pattern`, `min_length`, `max_length`, `starts_with` and `ends_with` on a string, and `minimum` and `maximum` on a number. Every value is checked against its type and constraints before any template runs. A value the model wrote that fails is refused back to the model as an invalid argument, and nothing is sent ([Type checking](../reference/parameters.md#type-checking)).
   - `required` names the properties that must have a value. A property it does not name, and nothing supplies, is null.
   - A property with a `default` has it supplied whenever nothing else does, whether or not it is required.
   - `require_binding` names the properties every agent using this tool MUST bind. An agent that references the tool without one of those bindings is refused when it is saved ([Bindings](../capabilities/bindings.md)).

   A tool MUST be refused when an action declares a parameter with the same name as a root parameter, and when a template references a parameter that is not declared or has no `description`.

   A tool reaches configuration and credentials through [connections](../reference/parameters.md#connections), not through parameters.

### Actions

7. **`actions`** — Defines the outbound actions this tool exposes. A tool MUST declare at least one action, unless `mcp.server_tools` gives it two ([Tool Runtimes](tool-runtimes.md#mcp)). Each action has:
   - A `name` and `description` identifying it to the model. The name follows the same form as a tool name and is unique within the tool.
   - An optional `parameters` schema, in the same dialect as the tool's. It MUST NOT redeclare a root parameter.
   - Exactly one runtime in the `execute` block.
   - An optional `output` block of JMESPath maps that route the result to the task context and to the model separately ([Tool Runtimes](tool-runtimes.md#output-routing)).
   - An optional `await: task` ([Awaiting a task](#awaiting-a-task)).

   The runtime presents individual actions — not the tool itself — to the model as callable functions.

### Events

8. **`events`** — When present, defines inbound events this tool can receive. Events are the inbound counterpart to actions. When an agent declares the tool as a capability, every event of the tool is subscribed for that agent's tasks.

   Each event has:

   - **`name`** — follows the same form as an action name, and is unique among the tool's events.
   - **`description`** — optional. It is not shown to the model.
   - **`message`** — required and non-empty. A template over the inbound payload: only `{event.payload.*}` tokens are interpolated, and a token that does not resolve stays in the text as written. The result is the `message` of the input the event produces.
   - **`parameters`** — optional per-event inputs to `receive.filter`, supplied by agent bindings and never shown to the model. They share the allow list namespace with root and per-action parameters ([Action Allow List](../reference/parameters.md#action-allow-list)).
   - **`receive`** — the delivery mechanism. Exactly one sub-type is present.

   An event that passes its filter reaches the task as a new input carrying only `message` ([Events](../capabilities/events.md)).

   **`webhook`** — The external platform POSTs each event to an endpoint the implementation exposes for the tool and the event. How that endpoint is addressed is implementation-defined. The runtime listens passively: nothing is registered or renewed. An implementation MAY discard a delivery identical to one it routed recently.

   - `filter` — a CEL expression over `event.payload` and `parameters`, where `parameters.X` is the list of strings in X's action allow list entry. The filter rules are in [Action Allow List](../reference/parameters.md#action-allow-list).
   - `secret` — optional. One `{expression}` resolving to the shared secret, usually a secret field of a connection: `{connection('github').service_auth().webhook_secret}`. When it is set, each delivery MUST carry a hex-encoded HMAC-SHA256 of the raw request body in a signature header, and a delivery whose signature does not verify is discarded. The secret is resolved on every delivery, with no task and no acting user. Connection fields and `.service_auth()` are available; `.user_auth()` and `{parameters.*}` are not. Consent does not apply. A delivery whose secret does not resolve is discarded.

   **`subscription`** and **`poll`** — reserved. Each accepts only `filter`. A tool MAY declare them, but no runtime in this version delivers events through them. Their full designs are on the [Proposed](../proposed.md#subscription-and-poll) page.

   Event subscription timeouts are not part of this version ([Proposed](../proposed.md#event-timeouts)).

### Runtime Backends

Each action names its runtime in its `execute` block, and exactly one runtime key is present per action. The template fields of each runtime are listed below. Every template field supports these roots unless noted otherwise. `cel` and `python` code is not a template.

| Root | Description |
|---|---|
| `{parameters.<key>}` | The call's arguments: the model's, a binding's, or a default. Every declared parameter is present, null where nothing supplied it. |
| `{connection('<name>').<field>}` | A non-secret field of a named connection — base URL, project, region, tenant. |
| `{connection('<name>').user_auth(scopes?).<field>}` | A credential for the task's responsible user; `.token` is the bearer token. The runtime supplies the user's identity. |
| `{connection('<name>').service_auth(selector?).<field>}` | A credential for the runtime's own machine identity; `.token` is the bearer token. The optional selector names one target resource. |
| `{session.<key>}` | A key a `stateful_session` `start` request extracted. Available only in a tool that declares `stateful_session`, and only for a key some `start` request extracts. |
| `{runtime.api_root}` | The runtime's own API root URL. |
| `{runtime.version}` | The runtime's version string. |
| `{runtime.user_auth().token}` | A token for the runtime's own API, acting as the task's responsible user. It is accepted only under `{runtime.api_root}`. |
| `{agent.name}`, `{agent.workspace}` | The name of the agent running the task, and the namespace that holds the agent. `agent` has no other fields. |
| `{task.id}`, `{task.namespace}`, `{task.first_turn}` | The current task: its id, its namespace, and whether it is still answering its first input. |
| `{mount.<key>}` | Implementation-defined mount values. This specification defines none; see [Mount](mount.md). Present only when the agent's `mount` list is non-empty. |

`{context.*}` and `now()` are not available in tool templates, and a tool that uses either MUST be refused. Task context reaches a tool through agent [bindings](../capabilities/bindings.md). The `connection(...)` roots are where a tool SHOULD obtain its credentials and deployment configuration. See [Connections](../reference/parameters.md#connections) for resolution and its waits.

**Types.** A field that is one whole `{expression}` and nothing else keeps the type the expression produced. This applies to a string value in a `json` body, a `query` value, and a classifier's `input`. Everywhere else, and wherever a token sits beside literal text or another token, the result is a string. In a string, a null renders as `null`, and a map or a list renders as JSON. A `json` body is a YAML mapping, or one whole `{expression}` whose value is the whole body.

**A failed template fails the turn.** A `{…}` that does not evaluate — a field the connection does not have, a credential accessor its credential cannot serve, a value of a shape the field cannot take — is an infrastructure error: the call is not made, the task fails its turn (see [Task Lifecycle](../capabilities/task-lifecycle.md#errored)), and the model never sees it. A connection without consent, a missing credential and a user who has not signed in do not fail the template; they hold the call until they are resolved. To refuse a bad argument, declare a [parameter constraint](../reference/parameters.md#value-constraints). A value that breaks a constraint is refused back to the model as an invalid argument, and the model can correct it.

#### `cel`

```yaml
execute:
  cel:
    expression: str   # a full CEL expression, not a template
```

The `expression` field is a full CEL expression. Its roots are `context` (the task context), `input` (the call's arguments, with `type: file` arguments already resolved to references), `output` (always null), `action` (the action's name), `task`, `runtime`, and the function `now()`. It MAY also call the waits, consent functions and mount functions listed in the [CEL Reference](../reference/cel.md). It returns a JSON-serialisable value. An expression that does not compile MUST be refused when the tool is written.

#### `stateless_http`

```yaml
execute:
  stateless_http:
    method: GET | POST | PUT | PATCH | DELETE | HEAD
    url: str                     # scheme, host and path; no query. MAY be relative to base_url, or empty
    query: dict[str, str] | None # the query's parameters
    headers: dict[str, str] | None
    json: object | None          # structured body; at most one of json, body and form
    body: str | None             # raw string body
    form: dict[str, str] | None  # form fields, encoded as the query is
    response: file | None        # the body is a file, written to the mount
    upload: object | None        # streams a mount file to the remote
    redirect: object | None      # how a redirect is followed, and what it carries

# Tool level
stateless_http:
  base_url: str | None           # prepended to a relative url; no query
  headers: dict[str, str] | None
  sign_with: str | None          # a connection whose credential signs each request
```

`method` is written literally. `url`, the keys and values of `query` and `form`, the values of `headers`, `body`, every string value in `json`, and the values of `upload.headers` and `redirect.headers` are templates, as are the tool-level `base_url` and `headers` values. `upload.content` names a `type: file` parameter and is not rendered. `sign_with` is a literal connection name. See [Tool Runtimes](./tool-runtimes.md#stateless_http).

#### `stateful_session`

The session is declared at tool level: its `start` and `end` requests and its `connection`. Every request in `start` and `end`, its `redirect.headers` included, and the `connection` block support `{expression}` interpolation. An action declares only what to send, and its `json` and `body` are templates. `{session.<key>}` references are resolved once `start` has extracted them, and a request may not reference a key its own `extract` produces. See [Tool Runtimes](./tool-runtimes.md#stateful_session).

#### `mcp`

The server is declared in the tool-level `mcp` block. `mcp.url` accepts only `{connection(...)}` tokens, and the values of `mcp.headers` and `mcp.redirect.headers` are templates. An action names the server tool it calls in `execute.mcp.tool_name`, which is not a template. See [Tool Runtimes](./tool-runtimes.md#mcp).

#### `kubernetes_job`

`namespace`, the cluster's address fields and every string value in `spec` support `{expression}` interpolation. `cluster.connection` is a literal connection name. The schema is in [Tool Runtimes](./tool-runtimes.md#kubernetes_job).

#### `python`

`script` is never interpolated: braces in it are Python. Parameters reach the script as data. See [Tool Runtimes](./tool-runtimes.md#python).

#### `classifier`

`input`, each `question`, `yes_means`, `no_means` and every category and level description support `{expression}` interpolation; a whole `{expression}` as the `input` keeps its type, so an object reaches the classifier as structure. Question names and category and level keys are not templates. See [Tool Runtimes](./tool-runtimes.md#classifier).

The `openapi` runtime is not part of this version ([Proposed](../proposed.md#openapi-runtime)).

### Top-Level Runtime Blocks

A tool MAY declare a top-level `stateless_http`, `stateful_session`, `mcp` or `kubernetes_job` block. The same interpolation roots apply. Each runtime decides how its block relates to the actions:

- **`stateless_http`** — `base_url` is prepended to each relative action `url`. `headers` are merged into each action's headers, and an action's header overrides a tool header of the same name. `sign_with` applies to every request.
- **`stateful_session`** — holds the session: `start`, `end` and `connection`. An action says only what to send.
- **`mcp`** — declares the server, and only here.
- **`kubernetes_job`** — `namespace`, `cluster` and `mount` apply to an action that declares none. An action's `cluster` or `mount` replaces the tool's whole; the two are never merged. `spec` belongs to each action.

## Awaiting a task

An action MAY declare `await: task`. The endpoint it calls gives a task an input, and that task's reply, not the HTTP response, is the call's result. The call waits until the task replies. Only a `stateless_http` action that addresses the runtime's own API under `{runtime.api_root}` and sends a `json` body can declare it.

```yaml
actions:
  - name: ask_analyst
    description: "Asks the analyst agent a question and waits for its answer."
    await: task
    parameters:
      type: object
      properties:
        question:
          type: string
          description: "The question to ask."
      required: ["question"]
    execute:
      stateless_http:
        method: POST
        url: "{runtime.api_root}/tasks"     # a runtime endpoint that creates a task
        headers:
          Authorization: "Bearer {runtime.user_auth().token}"
        json:
          agent: analyst
          input:
            message: "{parameters.question}"
```

The implementation writes the call's reply address into the `json` body and sets the `Idempotency-Key` header, and the author writes neither. The caller can address the task afterwards through its handle, with `tasks.<handle>.reply(…)` and `tasks.<handle>.copy_file(…)`. See [Awaiting a Task](../capabilities/awaited-tasks.md) for the request, the validation rules, handles and replies.

## Answering with a file

A capability that produces a file answers with a **reference** to it, never with its content. The reference is the `{root}://{name}` form ([Mount](mount.md#file-references)), so the answer can be passed straight into any `type: file` parameter.

A capability answers a file in one of two forms; every `type: file` parameter accepts both:

| What the runtime knows | What it answers with |
|---|---|
| The reference | The reference, as a string: `"task://out.csv"` |
| The reference, and what it learned by looking at the object | The **file record** `{path, mimeType, sizeBytes, hash}`, whose `path` is the reference |

A runtime that already looked at the object, for example to write a download, answers with the file record. A runtime that would have to look again answers with the reference.

A result naming several files carries them in a `files` list, each element in either form, in the order the runtime placed them. A result that is one file is that file, not a list of one.

A `type: file` parameter converts either form to the reference before the capability runs, so a model can pass a file from one result to the next without knowing which form it got. In this capability script, `drive.download` answers with a file record, and `docs.summarise` declares its `document` parameter `type: file`:

```cel
docs.summarise({"document": drive.download({"file_id": "1a2b3c"})})
```

The schema alone decides what is a file. A reference in a parameter of any other type is an ordinary string.

A reference in a result attaches nothing to the model's context. A model that wants to read a file passes the reference to a capability that reads it, such as a CEL tool calling `mount.attach` ([Mount](mount.md)).

## Example

### Tool with Actions Only

```yaml
kind: "commonagents.info/v1/tool"
name: "github_file"
description: "Reads and writes files in a GitHub repository."

parameters:
  type: object
  properties:
    owner:
      type: string
      description: "The repository owner."
    repo:
      type: string
      description: "The repository name."
    path:
      type: string
      description: "The file path within the repository."
    branch:
      type: string
      description: "The branch to read from or write to."
      default: "main"
      pattern: "^[A-Za-z0-9._/-]+$"
  required: ["owner", "repo", "path"]
  require_binding: ["owner", "repo"]

stateless_http:
  base_url: "{connection('github').base_url}"
  headers:
    Authorization: "Bearer {connection('github').service_auth().token}"

actions:
  - name: read_file
    description: "Reads the contents of a file."
    execute:
      stateless_http:
        method: GET
        url: "/repos/{parameters.owner}/{parameters.repo}/contents/{parameters.path}"
        query:
          ref: "{parameters.branch}"
        headers:
          Accept: "application/vnd.github.v3.raw"

  - name: write_file
    description: "Creates or updates a file."
    parameters:
      properties:
        content:
          type: string
          description: "The new file content, base64-encoded."
    execute:
      stateless_http:
        method: PUT
        url: "/repos/{parameters.owner}/{parameters.repo}/contents/{parameters.path}"
        json:
          message: "Update {parameters.path}"
          content: "{parameters.content}"
          branch: "{parameters.branch}"
```

The manifest holds no token and no host. `owner` and `repo` are supplied by the agent that uses the tool (naming them in `require_binding` makes those bindings mandatory), and the credential and base URL are read off the `github` connection at execution time. A `branch` the model writes that does not match its `pattern` is refused back to the model before any request is sent.

### Tool with Actions and Events

```yaml
kind: "commonagents.info/v1/tool"
name: "github_pr"
description: "Creates and manages GitHub Pull Requests."

parameters:
  type: object
  properties:
    owner:
      type: string
      description: "The repository owner."
    repo:
      type: string
      description: "The repository name."
  required: ["owner", "repo"]
  require_binding: ["owner", "repo"]

stateless_http:
  base_url: "https://api.github.com/repos/{parameters.owner}/{parameters.repo}"
  headers:
    Authorization: "Bearer {connection('github').service_auth(parameters.owner).token}"

actions:
  - name: create_pr
    description: "Opens a new pull request."
    parameters:
      properties:
        title: { type: string, description: "The pull request title.", min_length: 1 }
        body:  { type: string, description: "The pull request description." }
        head:  { type: string, description: "The branch holding the changes." }
        base:  { type: string, description: "The branch to merge into." }
      required: ["title", "head", "base"]
    execute:
      stateless_http:
        method: POST
        url: "/pulls"
        json:
          title: "{parameters.title}"
          body: "{parameters.body}"
          head: "{parameters.head}"
          base: "{parameters.base}"
    output:
      llm:
        number: "number"
        url: "html_url"

  - name: list_prs
    description: "Lists open pull requests."
    execute:
      stateless_http:
        method: GET
        url: "/pulls"
        query:
          state: "open"

events:
  - name: comment
    description: "A comment was posted on a pull request."
    message: >
      {event.payload.comment.user.login} commented on
      PR #{event.payload.issue.number}: {event.payload.comment.body}
    receive:
      webhook:
        secret: "{connection('github').service_auth().webhook_secret}"
        filter: >
          event.payload.action == 'created'
          && has(event.payload.issue.pull_request)
          && event.payload.repository.owner.login in parameters.owner
          && event.payload.repository.name in parameters.repo

  - name: review
    description: "A review was submitted on a pull request."
    message: >
      {event.payload.review.user.login} submitted a
      {event.payload.review.state} review on PR
      #{event.payload.pull_request.number}: {event.payload.review.body}
    receive:
      webhook:
        secret: "{connection('github').service_auth().webhook_secret}"
        filter: >
          event.payload.action == 'submitted'
          && event.payload.repository.owner.login in parameters.owner
          && event.payload.repository.name in parameters.repo
```
