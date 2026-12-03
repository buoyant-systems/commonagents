---
id: awaited-tasks
sidebar_position: 5
title: Awaiting a Task
description: Capability calls answered by another task's reply — delegation and tool actions that declare await task — and how a caller addresses that task afterwards.
---

# Awaiting a Task

A capability call MAY be answered by a task rather than by its own response. The call gives a task an input, by creating the task or by continuing one, and that task's output is the call's result whenever it arrives. The calling task waits on the call until then, and the wait survives the calling task being unloaded and resumed.

Two kinds of call await a task: a delegation to a sub-agent, and a tool action that declares `await: task`. Both are addressed and replied to in the same way.

## Delegation

When an agent's capability key references another agent, the runtime offers one action on it, `send`, which gives the sub-agent an input and awaits its reply ([Agent](../resources/agent.md#sub-agent-delegation)). It always creates a new child task.

```cel
analyst.send("summarise this")
analyst.send({"message": "and this one", "attachments": ["workspace://contract.pdf"]})
```

`send` behaves as a tool action that declares `await: task`. Its arguments are the sub-agent's input: `message`, then `attachments`, then the sub-agent's own parameters.

A script that names `analyst` and does not call `send` MUST be reported to the model, not finished silently. `send()` with no arguments is a complete call where `message` and each required parameter of the sub-agent have a default or a binding. A `send` that passes attachments does not need `message`. If the sub-agent requires `attachments`, a `send` MUST pass at least one file unless the sub-agent's default or a binding supplies one.

## Tool actions that await a task

A tool action MAY declare `await: task` ([Tool](../resources/tool.md#awaiting-a-task)). The endpoint it calls gives a task an input, and that task's output, not the HTTP response, is the call's result.

1. `task` is the only value. An action without `await` is answered by its own response.
2. The implementation writes the call's **reply address** — the calling task and the call — into the request's `json` body as `reply_address`. The author writes nothing for it. The rest of the body is sent as its template renders.
3. The implementation sends an `Idempotency-Key` header naming the calling task and the call. A call may be sent more than once, and every attempt carries the same key, so the endpoint creates one task or gives one input however often the call is sent.
4. The endpoint answers with the [Task Status](./task-status.md) of the task that will reply, and the call waits for that task's reply. The status's `input_url` is where the task takes follow-up inputs. The caller keeps it under the task's handle, together with the arguments the call was made with, bindings and defaults included.
5. A non-2xx response fails the call at once, carrying the response, as it does for any action. This is how an endpoint refuses a call without creating a task.
6. A response naming the calling task itself fails the call. A task cannot await its own reply.

An implementation MUST refuse at save an action that declares `await: task`:

- on any runtime other than `stateless_http`, since no other runtime can carry a reply address;
- whose address does not begin with `{runtime.api_root}`, directly or through the tool's `base_url`, since nothing outside the implementation can reply to the call;
- that has no `json` body, or whose `json` body sets `reply_address` itself;
- whose headers set `Idempotency-Key`, in any letter case;
- that also declares an `output` block.

The HTTP method is not restricted. It governs only the request that creates the task.

## Handles

A call that awaits a task answers with a **handle** to that task. The model addresses the task through the handle afterwards.

1. A handle belongs to the calling task. It is minted when the call yields a task, and two callers awaiting the same task each hold their own handle for it.
2. It is written `{base}_{n}`, where `n` counts from 1 the tasks that base has yielded in the calling task. The base is the agent a delegation opened (`analyst.send` gives `analyst_1`), or the action a tool action named (`builder.start_build` gives `start_build_1`). Where two awaiting capabilities would share a base, each takes its whole name instead, joined with underscores: `crm_create_case_1` beside `helpdesk_create_case_1`.
3. A handle is minted once and never renamed or renumbered, including after its task ends.
4. The call's result carries the handle in place of the task's id. The model never sees or writes a task id.
5. Handles exist wherever a capability awaits a task, and the calls written on them are the same whichever kind of call opened the task.

Handles are reached through the reserved `tasks` value, as `tasks.analyst_1`. It is declared only when some capability of the agent awaits a task. A `reply` or `copy_file` written on anything other than a handle MUST be refused, naming what `tasks` holds.

## Giving a follow-up input

`tasks.<handle>.reply(…)` gives the awaited task a **follow-up input** and awaits its next reply.

```cel
tasks.analyst_1.reply("and the Q3 figures too")
tasks.analyst_1.reply({"message": "use this one", "attachments": ["task://q3.xlsx"]})
```

1. It takes `message` and `attachments`. `attachments` is offered only where the caller has a mount. `message` is required unless the reply passes attachments; a reply with neither MUST be refused. Any other key MUST be refused, naming it. `message` comes first, so a reply that is only a message is written as one string.
2. It is an invocation of the capability that opened the task. It runs that capability's middleware, where `input` is `{message, attachments}`, it counts against the agent's limits, and it is recorded among that capability's invocations.
3. No binding applies to it, because it takes none of the parameters a binding fills.
4. For a tool action, the implementation makes the request: a `POST` to the `input_url` the task's status gave, with the body `{"input": {"message": …, "attachments": […]}}`. The action's own address, query and body are not used. Its headers are sent, rendered against the arguments of the call that opened the task. An `input_url` outside the implementation is never sent to.
5. Where the endpoint refuses the input, the call fails with the response.

## Copying a file out

`tasks.<handle>.copy_file(name)` copies one file out of the awaited task into the caller's own `task://` scope.

```cel
tasks.analyst_1.copy_file("report.pdf")
```

1. `name` is a bare name in the awaited task's own `task://` scope. A root names a scope of the agent and task that are running, so `task://` here would name the caller's own scope. A name carrying a scheme MUST be refused, saying to write the name alone. This is the one place a file is named without a root ([Mount](../resources/mount.md#file-references)).
2. The file lands in the caller's `task://` scope under the source's base name, and the caller does not choose where. A file already there under that name is overwritten. The copy is a [runtime write](../resources/mount.md#runtime-writes).
3. The copy shows the file to nobody. The caller's model sees its content only if a capability reads it later.
4. It answers with the file it placed, in the forms any file-producing capability uses ([Tool](../resources/tool.md#answering-with-a-file)).
5. The handle decides which task is read. A handle the caller does not hold names nothing, and is refused the same way whether or not such a task exists.
6. A file the awaited task does not hold is refused as not found, naming the task.
7. It is offered only to an agent with a non-empty mount.
8. It is the implementation's own capability, `tasks.copy_file`. It is recorded under that name in `context.capabilities` and counted against the agent's limits. Middleware cannot call it, because middleware holds no handle.
9. The size of one copied file MUST be bounded.

## How a task replies

An input given with a reply address keeps it. Replies follow the conversation's correlation rule ([TaskIO](./task-io.md)): an output answers every input committed after the previous output and no later than itself.

1. An output replies to every reply address on those inputs. One output replying to several callers is the ordinary case.
2. Each reply address is replied to exactly once. An input that commits after an output is answered by a later output.
3. A turn that produces no output replies to nothing. Its reply addresses stay outstanding until the task's next output or its end.
4. A reply MUST NOT be lost if it arrives before the caller has recorded its wait. A reply from a task the call does not await, or for a call that is no longer waiting, is dropped.

### When a task ends

A task that ends — `completed`, `errored`, `restricted` or `abandoned` — replies to every outstanding reply address with its terminal reason. An input accepted just before the end that reaches the task after it is answered the same way. A caller has no other way to learn that no output is coming. The call fails, with the terminal reason as its text.

### What a reply carries

A reply carries what a reader of the replying task's status and messages could see: the task's id, and the output's `message`, its `exposes` keys and its `error`. A reply from a task that ended carries its terminal reason. Nothing else crosses: no capability history, no event timeline and no error detail.

1. The reply is the call's result. An output carrying `error` fails the call, with the output's `message` as the failure's text.
2. The reply is handled as any capability result is. Its `after` middleware runs on it, and a failure goes where the capability's `on_error` sends it ([Middleware](./middleware.md#errors-on_error)).
3. An output carries no files ([Content: Outputs carry no files](content.md#outputs-carry-no-files)). A file the awaited task produced is brought across with `copy_file`.

## Which definition the child runs

1. A sub-agent key with a version suffix pins the sub-agent, as a suffix pins a tool: the child runs that version.
2. A key without one runs the sub-agent's current definition, read when `send` is called, so agents that call one another can be updated independently.
3. In both cases the calling model is shown the sub-agent's parameters as they were when the calling task was created, less those the caller binds.
4. Before creating the child, the implementation checks the call as the child's first input. Where the check fails, `send` MUST NOT create the child. The call fails with an error saying why and carrying the parameters the definition takes, less those the caller binds, and the model writes the call again. For an unpinned key, this is how the model learns that the sub-agent has changed.
5. A repeated attempt of a call that already created its child returns that child, without checking again.
6. A child keeps the parameters of its first input. A later change to the sub-agent's schema does not reach a child that already exists, and `reply` carries only `message` and `attachments`.
