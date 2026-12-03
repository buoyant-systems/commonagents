---
id: tool-runtimes
sidebar_position: 3
title: Tool Runtimes
description: The available execution backends for tool actions and event receive runtimes in the Common Agent Specification.
---

# Tool Runtimes

A tool declares its execution behaviour through two kinds of runtimes:

- **Action runtimes** — declared in an action's `execute` block. Determines how an outbound action invocation is executed (HTTP, CEL, MCP, etc.).
- **Receive runtimes** — declared in an event's `receive` block. Determines how an inbound event reaches the task.

Both follow the same pattern: the runtime type is identified by which sub-key is present in the block.

---

## Action Runtimes

Every tool action must declare exactly one runtime backend in its `execute` block. The action runtimes are `cel`, `stateless_http`, `stateful_session`, `mcp`, `kubernetes_job`, `python` and `classifier`. The `openapi` runtime is not part of this version ([Proposed](../proposed.md#openapi-runtime)).

### Errors

Every call a runtime makes ends in exactly one of four outcomes, and the runtime MUST report each as what it is:

| Outcome | What it is | Where it goes |
|---|---|---|
| **Result** | The call produced one. | Through the capability's `after` list, then to the model. |
| **Failure** | The call was made and produced no result: the remote answered with an error or with an HTTP status the action does not succeed on, a response that is not an answer, a script stopped for time or memory, a job that failed, or a host that could not be reached (DNS, a refused connection, TLS, a timeout). | Where the capability's `on_error` sends it — to the model by default ([Middleware](../capabilities/middleware.md#errors-on_error)). |
| **Infrastructure error** | The call cannot be made as defined: a template that does not evaluate, a credential accessor the connection's credential cannot serve, a runtime the implementation does not run, a definition missing what it needs. | The call is not made, the task fails its turn (see [Task Lifecycle](../capabilities/task-lifecycle.md#errored)), and the model never sees it. |
| **Wait** | The call cannot be made yet: a connection awaiting consent, a sign-in, a missing credential, or capacity — a full session pool, a remote that answered 429 or 503 while a session opened, or a classifier provider that is rate limited or overloaded. | The task waits, and the call is made when the wait resolves. |

1. A refused session-opening request is the call's Failure, as the same answer to the action would be. A runtime MUST NOT report a remote's answer as an infrastructure error.
2. A Failure is one the model or an `after` list can act on. An infrastructure error is one only the author or the deployment can fix; the model never receives it.
3. A runtime reporting a Failure MUST give it text. A failure that arrived without text, such as an error result whose content is all non-text, is described by what did arrive.
4. A request outside its credential's [audience](../reference/parameters.md#audience) is not sent. It is a Failure naming the credential and the host.

### Credential challenges

This applies to `stateless_http`, `stateful_session` (its `start` and `end` requests included) and `mcp`. The runtime knows which credentials each request carried, and reads the challenge from the `WWW-Authenticate` response header.

| Request carried | Response | The runtime |
|---|---|---|
| A user credential (`user_auth()`) | 401 | Discards the stored access token, renders the request again (which refreshes the token) and retries once. A second 401 discards the stored grant and holds the call on a sign-in Wait. |
| A user credential | 403 `insufficient_scope` | Holds the call on a sign-in Wait for the call's scopes plus the challenged scopes. |
| An OAuth2 client's own token (`service_auth()`) | 401 | Discards the token, mints a new one and retries once. A second refusal is a Failure. |
| An OAuth2 client's own token | 403 `insufficient_scope` | Mints a token with the challenged scopes added and retries once. A second refusal is a Failure. |
| Any other credential, such as an API key or an installation token | 401 or 403 | A Failure naming the connection. |
| No credential | 401 | A Failure saying the server requires authorisation the tool does not have. |

A 403 without `insufficient_scope` is handled as "any other credential", whatever the request carried. A `stateful_session` `end` request that still needs a sign-in gives up: the session is released and left to the remote's own expiry.

### Redirects

This applies to `stateless_http`, `stateful_session` and `mcp`. A request follows redirects. What a redirect carries is built from the original request under the request's `redirect` block, so a token goes no further than its credential's [audience](../reference/parameters.md#audience) allows. The implementation bounds how many redirects a request follows.

```yaml
redirect:
  follow: bool | None               # default true
  require_same_host: bool | None    # default false
  copy_headers: always | matching_domain | matching_audience | never | None  # default matching_audience
  headers: dict[str, str] | None    # templates, set on every redirect
```

| Runtime | Where `redirect` goes |
|---|---|
| `stateless_http` | each action's `execute.stateless_http` |
| `stateful_session` | each `start` and `end` request. The connection follows no redirect: a handshake or request over it answered with one is a Failure naming the status and host, and an action MUST NOT declare `redirect`. |
| `mcp` | the top-level `mcp` block, for every request to the server |

An `upload`'s chunk PUTs declare no `redirect` and follow the defaults.

**Where each token is placed is recorded.** Every token a template mints is recorded with the field that placed it: the URL (`url`, `query`, `base_url`, `connection.url`), a header by name, the body (`json`, `body`, `form`), a `redirect.headers` entry by name, or an `upload.headers` entry by name.

**A token's scope** on a redirect is its credential's audience. A credential with none is scoped to the original request's host and its subdomains, over the same scheme.

1. **`follow: false`** makes a redirect a Failure naming its status and host. It MUST NOT be written with any other `redirect` field, and a tool that does MUST be refused.
2. **`require_same_host: true`** refuses a redirect to any host but the original request's.
3. **`copy_headers`** says when a redirect carries the request's headers:
   - `always`: on every redirect.
   - `matching_domain`: when the redirect's host has the original's registrable domain, by the public suffix list (`api.example.com` and `cdn.example.com` match).
   - `matching_audience` (default): when the redirect is inside the scope of every token those headers hold.
   - `never`: on none.

   In every mode, headers that describe the body (`Content-Type` and the like) go with it when a 307 or 308 resends it, and never without it, and a header holding a token is dropped where the redirect is outside that token's scope. Any other value MUST be refused.
4. **`headers`** are templates like the request's own headers, set on every redirect after any copied, replacing a copied header of the same name. A token in them goes only within its scope: a redirect outside it is refused, not sent without it.
5. **The body**, when a `307` or `308` resends it, carries its tokens. A redirect outside their scope is refused.
6. **Nothing else follows.** The redirect's URL is the server's `Location`, so no token in the request's URL goes with it. `Referer`, which would carry that URL, is never sent.
7. **`sign_with`** counts as a token in the `Authorization` header, scoped by its credential's audience. A redirect is signed only where rule 3 copies that header.
8. The original request is checked against every token placed in it. A token placed only in `redirect.headers` or `upload.headers` is not on it.
9. **An upload's chunks** carry only `upload.headers`, so each is checked against those headers' tokens alone.
10. A refused redirect, or a request that could not be sent, is a Failure naming the connection or the reason, and the host. It MUST NOT carry the URL, which for a pre-signed link is itself a credential.

A redirect to a pre-signed link, as Microsoft Graph answers a request for a file's content, needs nothing by default: the token's audience does not cover the link's host, so the redirect carries none of the request's headers. A header the link needs is declared for it:

```yaml
execute:
  stateless_http:
    method: GET
    url: https://graph.microsoft.com/v1.0/drives/{parameters.drive}/items/{parameters.id}/content
    headers:
      Authorization: "Bearer {connection('sharepoint').service_auth().token}"
    redirect:
      copy_headers: never
      headers:
        Range: "bytes={parameters.start}-{parameters.end}"
    response: file
```

An MCP request copies the protocol's headers only as `copy_headers` allows, though a resent body keeps its `Content-Type`. A server that redirects outside its token's audience is followed with `copy_headers: always`, which keeps them and still drops the token.

### Spans

Most runtimes hold nothing between invocations, so each call stands alone. A runtime that does hold something for a task between calls — a session, a job — holds it for a **span**. Each span names the event that ends it:

| Span | Ends when |
|---|---|
| `until_yield` | The task waits on something outside itself (a sign-in, a credential, a review, capacity, a timer), or one of the tool's calls waits on one while none of its calls is working. A call finishing does not end it, and neither does the model generating its next step, so it lasts across the rounds of a message. |
| `until_idle` | The task goes idle, including after an interrupt, or ends. |
| `until_eviction` | The task leaves the process holding it: evicted from memory, ended, or the process stops. |
| `until_end` | The task ends. |

`stateful_session` and `mcp` hold their sessions for the span the author's `lifespan` names. `kubernetes_job` holds its jobs `until_idle`.

What a runtime holds is recorded with the task. When a task loads in a process, the runtime restores what is still within its span and releases what is not, before the task does anything else. A process stopping does not end a span, except `until_eviction`. A task that is never resumed is not covered, and each runtime states its own backstop.

### Static validation

Whether an action can run is a question about the document, and an implementation MUST be able to answer it without the means to execute the action.

1. An action whose `execute` block names no runtime, or names two, MUST be refused.
2. An action that cannot run as written MUST be refused, naming the runtime and the reason: when the tool is written, and again when a task is created. Each runtime's section below lists its rules.
3. An implementation MAY run only some runtimes. A tool on a runtime the implementation does not run MAY still be saved, and a call to it is an infrastructure error.

### The query is a map

Every URL a runtime in this document issues follows one rule. Query parameters are declared in a `query` map, never written into `url`. A `url` or `base_url` containing a `?` MUST be refused at the write. Keys may carry `{expression}` tokens, which is how a tool reaches APIs that filter as `filter[field][operator]=value`.

```yaml
url: /api/v2/search.json
query:
  tag: "{parameters.tags}"                          # a list repeats the key: tag=a&tag=b
  "filter[{parameters.field}][{parameters.op}]": "{parameters.value}"
```

Rules an implementation MUST follow:

- **Values are percent-encoded in full** (space as `%20`, not `+`). A single `{expression}` keeps its type; a list becomes a repeated key.
- **In a key, the author's own bytes are sent as written and a token's bytes are percent-encoded** — so `filter[` and `]` reach the service intact and a supplied value can never leave the key it was written into. A key expression MUST produce a scalar or null, and MAY be the whole key.
- **An author's literal key text MUST NOT contain `&`, `=`, `?`, `#` or a space**, and a tool writing one is refused.
- **Null omits.** A null value, or a null anywhere in a key, sends nothing — never `filter[null][eq]`. An empty-string value still sends `key=`; an empty list sends nothing.
- **Two entries resolving to one key are a Failure** returned to the model, with no precedence either way.
- Parameters are rendered in key order, so one definition produces one request.

A websocket or gRPC URL declares its query the same way.

**`url` composes the address.** In `url`, a token's value is inserted as written, except that a space and a `#` are percent-encoded. A `/` is not encoded, so a value can span path segments. A tool whose path parameter must not do so constrains the parameter, for example with a `pattern`. An implementation MAY check the assembled URL against an egress policy before sending it.

### A form body is a map

A form body (`application/x-www-form-urlencoded`) is the query's format sent as the body, and has the query's hazard: a value written into `note={parameters.note}` becomes structure when it contains `&`. A request declares its form body as `form`, a map, and the runtime encodes it by every rule of [The query is a map](#the-query-is-a-map): a value is data, a key composes, a list repeats its key, a null omits its field, and two keys resolving to one are a Failure.

```yaml
method: POST
url: /v1/refunds
form:
  charge: "{parameters.charge}"
  "metadata[{parameters.key}]": "{parameters.value}"
```

- `form` sets `Content-Type: application/x-www-form-urlencoded` unless the request's headers name a `Content-Type`.
- A `body` that inserts a value MUST be refused where the `Content-Type` in effect is `application/x-www-form-urlencoded`. A literal form `body` is sent as written.

### Output routing

The `stateless_http`, `stateful_session`, `python`, `classifier` and `mcp` runtimes apply an action's `output` block. Other runtimes return their result unrouted, and `output` has no effect on them.

```yaml
output:
  context: dict[str, str] | None   # name -> JMESPath; stored on the task context
  llm: dict[str, str] | None       # name -> JMESPath; what the model is given
```

- `output.context` maps a name to a JMESPath expression over the result. What the expressions extract is stored on the task context, where middleware and `exposes` read it. With no `context` map, the whole result is stored.
- `output.llm` maps a name to a JMESPath expression over the result. What they extract is what the model is given. With no `llm` map, the model is given the whole result.
- A response body that is not JSON is a string, and `@` names it. The expressions are evaluated either way.
- An expression that fails to evaluate leaves its name out of the map. The other names are kept.
- A file result is not routed.

For `python` and `classifier`, the expressions address the fields of the runtime's own result, such as `stdout` or `answers`. For `mcp`, the runtime's section says which value the expressions read ([`mcp`](#mcp)).

**`readable(markup)`.** Beyond JMESPath's own functions, an expression can call `readable()`. It returns the text of an HTML document: script, style and other non-prose content dropped, block structure kept as line breaks, and same-origin links kept inline as `[label](/path)`, resolved against the address the body was read from.

- `readable(@)` treats the whole body according to the media type the origin declared. `text/html` and `application/xhtml+xml` are reduced. Any other `text/*` type, or no declared type, is returned unchanged. Any other type is replaced by a note naming the type.
- `readable(field)` reduces that field, whatever the body's media type.
- A value that is not a string — an object, a list, a number — is returned unchanged.

The runtime never inspects the bytes to decide what a value is.

### `cel`

Evaluates a [CEL](https://github.com/google/cel-spec) expression and returns its result as the action output.

```yaml
execute:
  cel:
    expression: str   # Must evaluate to a JSON-serialisable value
```

The expression's roots are `context`, `input` (the call's arguments, with `type: file` arguments already resolved to references), `output` (always null), `action` (the action's name), `task`, `runtime` and the function `now()`. It MAY call the waits, the consent functions and the mount functions ([CEL Reference](../reference/cel.md)). An expression that does not compile MUST be refused when the tool is written.

**Example:**
```yaml
- name: format_date
  description: "Returns the current time and the agent's name."
  execute:
    cel:
      expression: "{'date': now(), 'agent': context.agent.name}"
```

### `stateless_http`

Issues one HTTP request per call, with no state held between calls.

Each action's `execute` block:

```yaml
execute:
  stateless_http:
    method: GET | POST | PUT | PATCH | DELETE | HEAD
    url: str               # scheme, host and path. MUST NOT contain a query.
                           # supports {parameter} interpolation; MAY be a relative path or empty (see base_url)
    query: dict[str, str] | None  # query parameters; see "The query is a map" above
    headers: dict[str, str] | None
    json: object | None    # structured request body, serialised to JSON by the runtime
                           # (sets Content-Type: application/json). Interpolated values are escaped.
    body: str | None       # raw string request body, interpolated as-is
    form: dict[str, str] | None  # form fields; see "A form body is a map" above
    response: file | None  # the response body is a file; see "Files and the mount"
    upload: object | None  # streams a mount file to the remote; see "Files and the mount"
    redirect: object | None  # how a redirect is followed, and what it carries; see "Redirects" above
```

An action's `output` block sits on the action, beside `execute` ([Output routing](#output-routing)).

1. `method` MUST be one of the six listed, written literally.
2. At most one of `json`, `body` and `form` is set. A `GET`, `DELETE` or `HEAD` action MUST NOT set any. A `POST`, `PUT` or `PATCH` action MAY set none.
3. `json` is a YAML mapping, or one whole `{expression}` whose value is the body. A string value in it that is one whole `{expression}` keeps its type, so a number stays a number and a null stays null. Any other string value is composed text. A `json` written as a block-scalar string containing JSON MUST be refused.
4. `body` is sent as its template renders, with no encoding. Set its `Content-Type` in `headers`. Form fields go in `form`.

Use `json` for structured request bodies — the runtime serialises the object and escapes interpolated `{parameter}` values, so a value containing quotes or newlines is safe. Use `form` for form fields. Use `body` only when a pre-formatted raw string is required.

**Shared configuration.** A tool MAY declare a top-level `stateless_http` block (a sibling of `actions`):

```yaml
stateless_http:
  base_url: str | None            # prepended to every relative action url; MUST NOT contain a query
  headers: dict[str, str] | None  # merged into every action's headers
  sign_with: str | None           # a connection whose credential signs every request
```

- When an action `url` does not start with `http`, the runtime prepends `base_url`. An empty `url` addresses `base_url` itself. An action with no `url` on a tool with no `base_url` MUST be refused.
- Tool `headers` are merged into each action's headers. An action's header overrides a tool header of the same name.
- `sign_with` names a connection whose credential signs each request, for a service that authenticates the request itself by a signature rather than accepting a token. Nothing of the credential reaches a template. It is a literal connection name, and it is resolved and consented like any connection ([Connections](../reference/parameters.md#connections)). A tool that declares `sign_with` and has no `stateless_http` action MUST be refused.

**Example (shared `base_url` + a `json` body):**
```yaml
stateless_http:
  base_url: "https://api.example.com"
  headers:
    Authorization: "Bearer {connection('example').service_auth().token}"

actions:
  - name: send_message
    description: "Posts a message to a channel."
    parameters:
      type: object
      properties:
        message:
          type: string
          description: "The text to post."
          max_length: 4000
        channel:
          type: string
          description: "The channel to post to."
          pattern: "^[a-z0-9_-]+$"
      required: ["message", "channel"]
    execute:
      stateless_http:
        method: POST
        url: /v1/messages          # resolves against base_url
        json:
          text: "{parameters.message}"
          channel: "{parameters.channel}"
```

#### Files and the mount

`stateless_http` moves file content directly between the agent's [mount](mount.md) and a remote API. The bytes never pass through the model's context or the persisted task result; only a file reference does (see [Content](../capabilities/content.md)). A download (`response: file`) writes to the `task` scope, so it needs an agent whose mount includes `task`. An upload reads a `type: file` parameter, so it needs an agent with a non-empty mount ([Mount](mount.md)).

**Download — write a response body to the mount.** Set `response: file` on an action's `execute.stateless_http` to declare that the response body is a file. Whether an endpoint returns a file is decided by the schema — response `Content-Type` is never sniffed.

```yaml
execute:
  stateless_http:
    method: GET
    url: /files/{parameters.file_id}/content
    response: file        # stream the body into the mount instead of returning it inline
```

Instead of an inline result, the action returns a **file record** `{path, mimeType, sizeBytes, hash}`, where `path` is a `{root}://{name}` reference and `hash` is a content hash in an implementation-defined format. The body never enters the tool result, and the download attaches nothing to the model's context. The file keeps the server's `Content-Disposition` name when there is one, and a re-download overwrites it. An implementation names an unnamed response in a form it defines. The file record chains like any file result: into a later action's `type: file` parameter, into a CEL tool's `mount.*` functions, or into a call in a capability script. Without `response: file` the body is always an inline result.

An inline body the model cannot read as text — not valid UTF-8, or of a media type that is neither text nor JSON — MUST NOT be handed to the model as it is. It is replaced, before output routing, with a short placeholder naming its media type and size, and the call still succeeds. An implementation SHOULD record that this happened, since it means the action should declare `response: file`.

**Upload — stream a mount file to a remote API.** Add an `upload` block to an action's `execute.stateless_http` to send a mount file to a remote API using a resumable, chunked protocol. The action's own `method`/`url`/`json`/`headers` define the *session-creation* request; the `upload` block drives the transfer that follows.

```yaml
execute:
  stateless_http:
    method: POST                       # 1. session-creation request
    url: /upload/sessions
    json: { name: "{parameters.filename}" }
    upload:
      extract:                         # 2. where the upload URL is in the creation response
        json: str | None               #    JMESPath on the response body, OR
        header: str | None             #    a response header name — exactly one
      content: "{parameters.file}"     # 3. a `type: file` parameter carrying the file to upload
      chunk_size: int                  # 4. bytes per chunk
      response: file | None            # 5. optional: treat the completion response as a file
      headers: dict[str, str] | None   #    headers sent only on the chunk PUTs
```

The runtime:

1. Issues the session-creation request.
2. Extracts the upload URL from that response with `upload.extract`, which sets exactly one of `json` and `header`.
3. Resolves `upload.content`, a `{parameters.*}` reference naming a `type: file` parameter, to the bytes of the file that parameter was passed, and no other. A call that passed no file for it is a Failure, and nothing is uploaded.
4. PUTs the content to the upload URL in `chunk_size` byte ranges, each with a `Content-Range: bytes {start}-{end}/{total}` header. It continues while the API answers `308` or `202`, and completes on `200` or `201`.
5. Returns the completion response as the action result. With `upload.response: file`, it writes that response to the mount as a new file and returns its file record, which chains like any file result. A document converter is an example of an API that takes a file and answers with one.

A chunk answered with any other status is a Failure carrying the response. A completion response written to the mount is named as a download is.

Chunk PUTs carry only `upload.headers`, and do not inherit tool-level or action-level headers. They declare no `redirect` ([Redirects](#redirects)). A service that requires `Authorization` on every chunk gets it from `upload.headers`. The deployment bounds the total size of an upload, and the time allowed for each chunk and for the whole upload.

### `stateful_session`

Holds a live connection to a remote across calls — a browser over CDP, a sandbox over gRPC, a shell over a websocket. A durable resource behind the connection, such as a browser profile, is not declared here: expose creating one as a stateless action and bind its result.

A `start` hook establishes the session, an `end` hook releases it, and a `connection` block declares the one connection they bracket — its URL, how long it is held, and what the protocol permits.

```yaml
# Tool level. Each hook is a list, run in order.
stateful_session:
  base_url: str | None              # prefix for relative start/end urls; MUST NOT contain a query
  headers: dict[str, str] | None    # merged into every start/end request

  start:                            # establishes the session
    - method: str
      url: str                      # MUST NOT contain a query
      query: dict[str, str] | None
      headers: dict[str, str] | None
      json: object | None           # structured body; at most one of json, body and form
      body: str | None              # raw string body
      form: dict[str, str] | None   # form fields; see "A form body is a map"
      redirect: object | None       # how a redirect is followed; see "Redirects"
      extract: dict[str, str] | None    # session key -> JMESPath over the response
  end: [ ... ]                      # releases it; same shape, no extract

  connection:
    url: str                        # ws:// wss:// grpc:// grpcs://; usually {session.<key>}
    query: dict[str, str] | None
    headers: dict[str, str] | None  # sent on the handshake
    lifespan: until_yield | until_idle | until_eviction | until_end   # default: until_yield
    reconnect: auto | llm_driven                                       # default: auto
    idle_timeout_seconds: int | None  # close the connection after this long with no exchange
```

```yaml
# Action level — what to send, never where.
execute:
  stateful_session:
    json: object | None             # the frame to send; mutually exclusive with body
    body: str | None
    encoding: none | base64 | None  # how each received frame is decoded; default: none
    websocket:                      # for a ws:// or wss:// connection
      read_until: str | None        # JMESPath; read frames until it is true
      aggregate_output: str | None  # JMESPath; the string taken from each frame
    grpc:                           # for a grpc:// or grpcs:// connection
      message_type: str | None
      read_until: str | None
      aggregate_output: str | None
```

An action declares what to send. The destination is `connection.url`, resolved once after `start` and shared by every action of the tool. An action MUST NOT set `url`, `method`, `headers`, `query`, `form`, `redirect`, `response` or `upload`, and a tool whose action does MUST be refused. The connection follows no redirect ([Redirects](#redirects)). An action's `output` block sits on the action, beside `execute` ([Output routing](#output-routing)).

Both hooks are optional. Each request MUST return 2xx before the next one runs. `start` runs on the first call to any of the tool's actions within the span, and again whenever the span has no session, so it MAY run several times and MUST tolerate that. `extract` is allowed only on `start`, and a request in `start` can read the keys extracted by the requests before it, never its own. An extracted value keeps the type the remote answered with, and an integer too large for a signed 64-bit value is kept as its exact decimal text. The extracted values are what the connection, the actions and `end` address the session by. They MUST survive the task being resumed elsewhere, and MUST NOT be shown to the model. An `extract` expression that matches nothing fails `start`.

- **`lifespan`** — how long a session is held, as one of the [spans](#spans). The default is `until_yield`. `until_yield` is per tool: another tool still working does not hold this tool's session open. A session held `until_end` MUST NOT declare `end`; it is released by dropping the connection when the task ends.
- **`reconnect`** — who re-establishes a session whose connection was lost. `auto` (the default) means the session's state outlives the connection: the runtime redials, and the model is not told. `llm_driven` means the state died with the connection: the loss is reported to the model as a Failure, and the model's next call runs `start` again. Under `llm_driven` the abandoned session's `end` runs. Under either value, a request already sent when the connection was lost is never re-sent, and that call is a Failure.
- **`idle_timeout_seconds`** — closes the connection after this many seconds with no exchange over it. With no value, a deployment default applies. Under `auto` the session stays held and the next call redials. Under `llm_driven` the session ends and its `end` runs. An exchange in progress is never closed as idle.

How the runtime dials, holds and redials is implementation-defined. A connection it cannot recover leaves the span without a session, and the next call runs `start` again.

`end` runs when the runtime gives up a session: its span ended, an `llm_driven` connection was lost, or a stopped process left it behind (reconciled when the task resumes). A connection lost under `auto` does not run `end`. For a task that is never resumed, the backstop is the remote's own expiry.

**Outcomes.** A failure in `start` fails the call that triggered it, and `end` does not run. Whatever the remote answered — a refusal, a host that could not be reached, a response that is not JSON, an `extract` that matched nothing — is the call's Failure, and the next call runs `start` again. A 429 or 503 from a `start` request is a Wait for capacity: the task waits and tries again. Only a request the definition cannot build, or an `extract` expression that does not evaluate, is an infrastructure error.

**Sending and receiving.** An action's `json` is rendered with the call's arguments and sent as one frame. Without `read_until`, the runtime reads one response frame and returns it. With `read_until`, it reads frames until the expression is true for one. `aggregate_output` then concatenates the non-null strings it extracts from each frame; without it, the frames are returned as a list. An action that sets `aggregate_output` without `read_until` cannot run, and a call to it is an infrastructure error. `encoding: base64` decodes each frame before these expressions read it.

**Concurrent calls.** Several calls may be outstanding against one session. Over a websocket they are serialised: the runtime writes one frame and reads its response before it writes the next. Over gRPC they run concurrently.

**Validation.** A tool MUST be refused when:

- an action has no `connection.url` to send to;
- `connection.url` is a literal whose scheme is not `ws://`, `wss://`, `grpc://` or `grpcs://` (an address built by a `{…}` token is checked when it resolves);
- a `start` or `end` request has no `url`, or sets more than one of `json`, `body` and `form`;
- an `end` request declares `extract`;
- two `start` requests extract the same key;
- the lifespan is `until_end` and the tool declares `end`.

### `mcp`

Bridges to a [Model Context Protocol](https://modelcontextprotocol.io) server over its Streamable HTTP transport. Other transports are not part of this version ([Proposed](../proposed.md#mcp-stdio-and-sse-transports)).

The server is declared once, in a top-level `mcp` block (a sibling of `actions`):

```yaml
mcp:
  url: str                         # the server's endpoint; {connection(...)} tokens only
  headers: dict[str, str] | None   # sent on every request; values are templates
  redirect: object | None          # how every request follows a redirect; see "Redirects"
  lifespan: until_yield | until_idle | until_eviction | until_end   # default: until_end
  server_tools: bool | None        # default: false
  allowed_tools: list[str] | None  # narrows server_tools to these server tool names
```

An action names the server tool it calls:

```yaml
execute:
  mcp:
    tool_name: str
```

1. `url` is required. Every token in it MUST be a `{connection(...)}` expression, and a tool with any other token in `url` MUST be refused.
2. `headers` values are rendered on every request, so a refreshed token is used. `headers` MUST NOT set `MCP-Protocol-Version`, `Mcp-Session-Id`, `Mcp-Method`, `Mcp-Name` or any `Mcp-Param-*` header, in any letter case. The runtime writes these, after the tool's own headers. Nor may `redirect.headers` set them.
3. `lifespan` applies only to a server that requires a session (see *Sessions*).
4. Each declared action MUST set `tool_name`.
5. `allowed_tools` MUST NOT be set without `server_tools`.
6. A tool MUST declare at least one action unless it sets `server_tools`.

**Declared actions.** A tool declares each action it offers, naming one server tool. A declared action carries its own parameter schema, so it can be bound, constrained and wrapped in middleware like any action. A task's actions are fixed when the task is created, and nothing the server lists while the task runs changes them.

**Server tools.** With `server_tools: true`, the tool has two actions besides any it declares:

| Action | Parameters | Does |
|---|---|---|
| `list_tools` | none | Lists the server's tools, every page, as `{"tools": [{"name", "description", "input_schema"}]}`, each schema as the server wrote it. |
| `call_tool` | `name` (string, required), `arguments` (object, default `{}`) | Calls the named server tool with those arguments. |

1. The two actions are added when a task is created, and are fixed for the task like declared actions. A change in what the server lists does not change any task's actions.
2. They are ordinary calls. Sessions, results, files, consent, sign-in and credential challenges apply as they do to a declared action. Nothing reaches the server when the task is created.
3. Declared actions take precedence. A server tool a declared action calls is left out of `list_tools`, and `call_tool` refuses it, naming the action to use.
4. `allowed_tools` narrows both: `list_tools` lists only those names, and `call_tool` refuses any other name before sending anything.
5. A tool with `server_tools` MUST NOT declare an action named `list_tools` or `call_tool`.

A server tool reached through `call_tool` has no schema the runtime checks, no binding and no middleware of its own. Declare a server tool as an action where it needs those.

**Requests.** A server MAY ask, through `x-mcp-header` annotations in its tool schemas, for an argument's value to be copied into an `Mcp-Param-{name}` header. The runtime honours them: when a server rejects a call for a header mismatch, the runtime reads the annotations from the server's tool list and retries once. A server tool whose annotation is invalid cannot be called, and its calls fail with the reason.

**Results.**

1. A result asking for more input that carries only request state is sent again with that state, up to 3 times. A result asking the client for input it did not offer to provide fails the call, listing what was asked for.
2. A response stream that breaks fails the call, and the call is not retried, because the server may already have acted. The Failure says the outcome is unknown.
3. A protocol error from the server fails the call with the server's message.
4. Cancelling a call closes its request.

**Output routing.** A declared action's `output` block applies to the call's result ([Output routing](#output-routing)). The expressions read one value. The runtime takes it from the first row that matches the result:

| The result | The value the expressions read |
|---|---|
| carried files | the `{text, files}` map (see *Files*) |
| has `structuredContent` | `structuredContent` |
| has text that is JSON | the parsed JSON |
| has other text | the text as a string, named `@` |

1. Without `output`, the result is the text, parsed as JSON when it is JSON, or the `{text, files}` map. The runtime does not use `structuredContent` in that case.
2. An error result is not routed.
3. `list_tools` and `call_tool` have no `output` block, so their results are not routed.

**Sessions.** Some MCP revisions require a session, opened by a handshake. Against such a server, the runtime holds one session per tool per span, where the span is the one `lifespan` names. A server that holds no session ignores `lifespan`.

1. The session is opened on the tool's first call within the span, and later calls in the span reuse it.
2. A 404 to a request carrying the session's id means the server expired it. The runtime opens a new session and retries once.
3. When the span ends, the runtime closes the session, best effort. The session is recorded with the task, so a task resumed in another process reuses it while its span lasts.
4. A server that refuses to open a session, or cannot be reached, is the call's Failure. Nothing is kept, and the next call tries again.

**Authentication.** An MCP tool authenticates by naming a connection in `mcp.url` or `mcp.headers`, as any tool does. The runtime does not run MCP's own authorization flow. Sign-in is handled by the connection's credential. Consent, sign-in and credential Waits, [credential challenges](#credential-challenges) and the credential's audience apply as they do to any HTTP runtime.

```yaml
mcp:
  url: "https://mcp.example.com/mcp"
  headers:
    Authorization: "Bearer {connection('example').user_auth().token}"
```

**Discovery.** An implementation MAY let an author list a server's tools and write them into the tool as declared actions. Discovery is an authoring step. It is never consulted while a task runs.

#### Files

An MCP result may carry bytes as well as text.

- A content block carrying bytes — an image, audio, or an embedded resource carrying `blob` — is written to the mount and named in the result ([Tool](tool.md#answering-with-a-file)). The runtime places it in `task`. For an agent whose mount does not include `task`, the write MUST be refused, not redirected.
- A block carrying text, and an embedded resource carrying `text` rather than `blob`, stay text.
- A result with no byte-carrying block is its text; one with such a block is `{text, files}`.
- A file takes the resource's own base name where the block states one and it is a single path segment. Otherwise the implementation names it.
- The type a block declares is a hint. The runtime derives the file's type as it does for any file it places, and uses the declared type only as a last resort.
- An error result is its text. Nothing is written to the mount for a call the server reported as failed.

```json
{"text": "Here is the chart you asked for.",
 "files": [{"path": "task://chart.png", "mimeType": "image/png", "sizeBytes": 20481, "hash": "…"}]}
```

### `kubernetes_job`

Runs each call as a Kubernetes Job on a cluster the tool names, and returns the Job's output.

```yaml
kubernetes_job:              # on the tool, the action, or both
  namespace: str | None      # the action's, else the tool's, else an implementation default
  cluster:                   # required at the tool or the action
    connection: str          # literal connection name
    endpoint: str | None     # the cluster API server's https URL
    ca_data: str | None      # base64 PEM CA bundle for endpoint; empty trusts the system roots
  mount: list[workspace | agent | task] | None   # mount scopes the job's pod sees
  spec: KUBERNETES_JOB_SPEC  # on the action
```

**Cluster.** `cluster` MUST be present on the tool or on the action, and a tool with an action that has neither MUST be refused. An action's block replaces the tool's whole. The block names the cluster's address in `endpoint`, with `ca_data` beside it, and `connection`, whose credential authenticates every request the runtime sends to the cluster. An implementation MAY offer provider-specific ways to locate a cluster instead of `endpoint`. The connection is resolved and consented like any other, and its credential's audience is checked on every request. The credential never reaches the Job. `connection` is a literal name, and the address fields are templates.

**Job.** `spec` is a Job spec, read strictly: an unknown field is an infrastructure error. An action with no `spec` MUST be refused. Where the spec does not set them, the runtime sets the pod's restart policy to `Never`, the Job's backoff limit to 0, its active deadline to a deployment-set timeout, and its time to live after finishing to a deployment-set value. Every container receives the call's arguments as JSON in the `TOOL_INPUT` environment variable.

**Calls.** A call never blocks waiting for the cluster. The runtime creates the Job under a name derived from the task and the call, so a repeated attempt finds the same Job. It waits briefly for the Job to finish. A Job still running yields the call, which checks again later. A Job older than the timeout is deleted, and the call fails. A Job that no longer exists fails the call.

**Result.** A completed Job answers with the termination message of its pod's first container, or with the tail of that container's log where there is none. A failed Job is a Failure carrying the Job's failure reason and the same output.

**Mount.** `mount` lists the scopes of the agent's mount that the Job's pod sees. An action's list replaces the tool's whole. Absent from both, the pod sees no files and the rest of this paragraph does not apply. Every scope listed MUST be one the agent addresses: a call from an agent that lacks one is an infrastructure error.

- A mount is a copy. Before the Job's containers start, each scope is copied whole to `/mnt/<scope>/`. When they finish, the files they added or changed there are copied back.
- Each copy back is conditional on storage still holding what was copied in. A file another writer changed in the meantime is not overwritten, and is reported as a conflict.
- Nothing is deleted. A file the Job removed stays in storage.
- Symlinks, other non-regular files, and anything under `/mnt` outside the scopes' directories are not copied back, and are reported as ignored.
- The deployment bounds the size copied in, and the number and total size of files copied back. A call that exceeds a bound fails.
- The pod MUST NOT receive a storage credential that reaches beyond the mounted scopes.
- A `type: file` argument reaches `TOOL_INPUT` as its path in the pod: `task://data.csv` is `/mnt/task/data.csv`. A file argument in a scope the Job does not mount fails the call. Without a mount, a file argument is passed as its reference.

A completed Job with a mount answers with:

```json
{"text": "<the result as above>", "files": [file_record, …], "conflicts": ["task://…"], "ignored": ["/mnt/…"]}
```

`files` lists the files copied back, as file records, and each chains into a `type: file` parameter ([Tool](tool.md#answering-with-a-file)). `conflicts` and `ignored` appear only when they are not empty. A copy back that failed, or never reported, fails the call.

**Cleanup.** A task's Jobs are held `until_idle` ([Spans](#spans)). The runtime deletes a Job when a call sees it finish or time out, and deletes every Job of the task when the span ends, from any process. For a task that is never resumed, the Job's active deadline and time to live are the backstop.

### `python`

Runs a Python script in a sandbox.

```yaml
execute:
  python:
    script: str | None            # the script's source
    script_parameter: str | None  # the name of a parameter whose value is the source
    timeout_seconds: int | None   # MAY lower the deployment's time limit, never raise it
```

1. Exactly one of `script` and `script_parameter` MUST be set. `script_parameter` MUST name a parameter the action or the tool declares; it lets the model supply the program. A call whose `script_parameter` value is missing or not a string is a Failure.
2. The script is never interpolated: braces in it are Python.
3. Every resolved parameter is available to the script in the built-in dictionary `params`. A `type: file` parameter arrives as a `pathlib.Path` under `/mnt/<scope>/`, so `workspace://reports/q1.xlsx` is `/mnt/workspace/reports/q1.xlsx`. Every other parameter arrives as the value the call carried.
4. The sandbox has no network access, no subprocesses and no threads. The deployment bounds its memory, the files it may hold and its running time, and fixes the set of packages it can import.
5. Where the agent has a mount, the sandbox shows it under `/mnt`, one directory per scope the agent addresses. The view is lazy: a file's bytes are fetched only when the script reads it. A write is committed when the file is closed. The script sees the mount as it was when it started, plus its own writes. Deleting a file is refused. An agent with no mount has no `/mnt`.
6. Each call runs in a fresh interpreter, so nothing survives from one call to the next.

**Result.**

```json
{"stdout": "…", "stderr": "…", "exit_code": 0, "files": ["task://report.csv"]}
```

- A script that exits with a non-zero status is a Result, not a Failure. `exit_code` holds the status and `stderr` the traceback, so the model can correct the script or its inputs.
- `files` names the files the script wrote, as references, once each, in the order they were committed. It is present only where the agent has a mount, and is empty when the script wrote nothing.
- Output beyond the deployment's limit is truncated, and the truncation is marked in the text.
- A script stopped for exceeding its time or the deployment's memory is a Failure. Its text says why the script was stopped, followed by what it printed before that.

[Output routing](#output-routing) applies, with expressions over `stdout`, `stderr`, `exit_code` and `files`.

### `classifier`

A classifier returns typed, calibrated probabilities for a set of questions about one input, in one request.

```yaml
execute:
  classifier:
    input: str                 # {expression} interpolation; a whole {expression} keeps its type
    model: str | None          # "provider/model"; absent → the implementation's default classifier
    questions:
      <name>:
        type: binary | category | levels
        question: str          # {expression} interpolation supported
        yes_means: str | None  # binary: what a yes covers
        no_means: str | None   # binary: what a no covers
        threshold: float | None  # binary: in (0, 1]; adds decision = probability >= threshold
        categories: {<key>: str}  # category: at least two
        levels: {<key>: str}      # levels: at least two, written in order
```

Nothing here names a provider's API or a credential. Which classifier models are available, and the credential used, are implementation-defined. Every model is either a language model or a classifier. A classifier is never an agent's model, and a language model is never a classifier tool's. `model` is written `provider/model`, and a value without both parts MUST be refused.

**Questions.** A question's name is how its answer is read (`answers.<name>`). It MUST be an identifier — a letter or underscore, then letters, digits or underscores — and MUST NOT be a CEL reserved word. Every category and level key follows the same rule. Every question's text, and every category and level description, MUST be non-empty. `yes_means`, `no_means` and `threshold` are allowed only on a binary question. The question text and descriptions are templates; names and keys are not.

| Type | Asks | Answer |
|---|---|---|
| `binary` | whether a statement holds | `{probability}`, plus `decision` where a `threshold` is set |
| `category` | which one of a set the input belongs to | `{category, probabilities, confidence}` |
| `levels` | where the input sits on an ordered scale | `{level, probabilities, confidence}` |

`levels` is an ordered map: the order its keys are written in is the scale, from one end to the other. Implementations MUST preserve that order through every path a document takes. There is no fractional score; an "at least" test sums the probabilities of the levels it covers. `confidence` is how concentrated the distribution is, from 0 (spread evenly) to 1 (all on one key).

**Most probable key.** `category` and `level` are the key with the highest probability. A tie goes to the first category in name order, or to the first level as written. Where the provider reports no confidence of its own, `confidence` is `(p_max − 1/n) / (1 − 1/n)`, floored at 0, where `p_max` is the highest probability and `n` the number of keys.

**Result.** One object, the same for every classifier:

```json
{
  "answers": {
    "jailbreak": {"probability": 0.83, "decision": true},
    "intent": {"category": "refund", "probabilities": {"order_status": 0.1, "refund": 0.85, "other": 0.05}, "confidence": 0.78},
    "urgency": {"level": "this_week", "probabilities": {"next_week": 0.0, "this_week": 0.57, "today": 0.43, "outage": 0.0}, "confidence": 0.35}
  },
  "model": "example/classifier-1.0",
  "usage": {"input_tokens": 296, "output_tokens": 20}
}
```

`model` is the model that answered, as its provider named it. `usage` is what the call spent. It is not added to the task's token totals and does not count toward `max_cumulative_tokens`. It counts toward `max_capability_uses` like any call. Where an action has no `output.llm` map, the call's description shown to the model ends with a sentence naming every question and its answer fields.

**Model resolution.** The model is resolved on every call. It is the action's `model` where one is named, and otherwise the implementation's default classifier model. With neither, the call fails. The model MUST be a classifier model the implementation allows. Each provider states what its models can answer, such as how many categories or levels one question may have. A named model is checked against its provider when the tool is written; a default can change, so it is checked before each call.

**Failures.**

| Failure | Outcome |
|---|---|
| A question set the model's provider cannot answer | An infrastructure error |
| No model to run on, or a model the implementation does not allow | A Failure stating the reason |
| The provider is rate limited or overloaded | A Wait; the call is sent again later |
| The connection to the provider fails | Retried at once, up to three times, then a Failure |
| The provider refuses the credential | A Failure stating the provider's reason |
| An answer missing a question, or answering one that was not asked | A Failure |

A classifier reads its input as trusted, so text from outside can steer its answer. Give it only what the questions need, and do not replace the deterministic checks that decide what a capability may do. Typical uses:

```yaml
capabilities:
  screen: { include: [] }      # callable from middleware, never offered to the model
guardrails:
  before:
    # An input guardrail: the model never runs on a screened input.
    - assert: "!screen.check(input.message).answers.jailbreak.decision"
      deny_message: "That request can't be handled."
    # A fast path: answer a confident, closed question without the language model.
    - transform: >
        context.capabilities.screen.check.outputs.last().answers.intent.category == "order_status" &&
        context.capabilities.screen.check.outputs.last().answers.intent.confidence > 0.9
        ? answer("Your order is on its way.") : input
```

The `transform` reads the result of the call the `assert` made, from the task context, rather than calling the classifier again.

Where the agent offers `screen.check` to its model, a script can judge many items without them entering its context: `[...].map(i, screen.check({"text": i}).answers.intent.category)`.

---

## Receive Runtimes

Every tool event declares exactly one receive runtime in its `receive` block, identified by which sub-key is present, as `execute` is for actions.

Each receive runtime accepts an optional `filter`: a CEL expression over `event.payload` and `parameters` that decides whether an inbound event reaches the task. In a filter, `parameters.*` is the tool's action allow list for the task, and the filter rules are in [Action Allow List](../reference/parameters.md#action-allow-list). An event that passes reaches the task as a new input carrying only its rendered `message` ([Events](../capabilities/events.md)).

### `webhook`

The external platform POSTs events to an endpoint the implementation exposes for the tool and the event.

```yaml
receive:
  webhook:
    filter: str | None   # CEL routing filter; reads parameters.* as the allow list
    secret: str | None   # one {expression} resolving to the HMAC secret
```

The secret, signature verification and duplicate deliveries are specified in [Tool](tool.md#events). For an example, see [Tool with Actions and Events](tool.md#tool-with-actions-and-events).

### `subscription` and `poll`

Reserved. Each accepts only `filter`:

```yaml
receive:
  subscription:
    filter: str | None
```

```yaml
receive:
  poll:
    filter: str | None
```

A tool MAY declare either, but no runtime in this version delivers events through them. Their full designs are on the [Proposed](../proposed.md#subscription-and-poll) page.
