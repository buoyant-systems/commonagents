---
id: content
sidebar_position: 2
title: Content
description: Prose, and the files a message refers to — the mount references that carry everything that is not text.
---

# Content

A message's conversational content is **prose**: the `message` of its [TaskIO](./task-io.md), and nothing else. Everything else a message carries is either a value of the agent's own schema or a **file**, which lives in the agent's [mount](../resources/mount.md) and is named by reference.

The structured form of the model's own conversation — parts carrying text, a file reference, a MIME type — belongs to the runtime. The runtime builds it when a message reaches the model. It is not how a message is written, and nothing outside the runtime reads it.

## Bounds

`message` MUST NOT exceed **100 KB (100,000 bytes)**. Longer text is file content: it MUST be placed in the mount and handed over as a file reference. An implementation MUST refuse oversized prose with an error that says so, and MUST NOT transform it. An agent without a mount cannot accept text over this size.

## File references

A file reference is a URI whose scheme is its mount root — `task://report.pdf`, `workspace://brief.pdf` — and it names a file in the **receiving agent's own mount**. There is no form that fetches from somewhere else: every object a model can see lives in the mount it reads from.

1. An **input** hands files over through the well-known `attachments` key and through any parameter the agent declares as `type: file`.
2. An implementation resolves references in these positions only. A reference an agent writes **into its prose** is text, which tells a reader which file to look at. An implementation does not resolve it, rewrite it, or copy what it names.
3. The runtime resolves a reference against the mount for each model request. File bytes and delivery credentials for a file MUST NOT be persisted in task state.
4. A message never carries file bytes.

## Crossing a task boundary

When an input hands a file to a task — a parent handing a file to a child it delegates to, for example — the file MUST reach the recipient as a reference that resolves in the **recipient's own** mount. A reference outside the receiving agent's mount MUST NOT be put in front of a model.

1. Where the reference already resolves to the same object in the recipient's mount, it is **forwarded** unchanged and nothing is copied.
2. Otherwise the object MUST be **copied** into the recipient's `task://` scope and re-referenced there.
3. A copy into a recipient whose mount does not include `task` MUST be refused, naming the remedy. It MUST NOT be redirected to another scope.
4. The number of files one call may hand to a task, and their total size, MUST be bounded.

## Outputs carry no files

An output carries no files. It is prose, and its agent's `exposes` beside it. A file a task produced stays in that task's mount, and a reply neither carries it nor names it in a form the caller can resolve.

1. A reference published through `exposes` is a value like any other. It is **not** rewritten for its reader, so it resolves only for a reader who can reach that task's files.
2. A task that awaited another MAY copy one file out of it by name, with `tasks.<handle>.copy_file` (see [Awaiting a Task](./awaited-tasks.md)). That is a separate, explicit call, not the reply carrying the file.

## History and file delivery

The conversation history is the complete record of a task. It never holds file content; only the mount holds bytes. Every file that crosses the model boundary MUST leave an entry in the history, in both directions: a file handed to the model, and media the model generated once it lands in the mount.

A history entry for a file holds the file's reference and which way it crossed. It MAY hold a content hash, recording exactly which content the model was shown. It does not hold the file's type or size, which belong to the object in the mount and may change.

**How a file reaches the model is decided for each model request**, from what the file is at that moment and what the agent's input modalities admit (see [Agent](../resources/agent.md#model-capabilities)). A user's attachment and a file a capability attached MUST be treated the same way.

| Case | What the model is given |
|---|---|
| The agent declares the file's modality | The file's content, resolved from the mount for this request. |
| The modality is not declared, and text can be read out of the file | The text, headed as an extract and naming the format it came from. |
| The modality is not declared, and no text can be read out | A note naming the file and stating that its content is unavailable and must not be inferred. |
| Media the model generated | Nothing. The record is kept, but the media is never replayed to the model. |

1. The model MUST be told when it is given an extract rather than the file. An implementation MAY extract text; where it could not, the note MUST say why — for example, a document with no text layer, one too large to convert, or a format with no text at all.
2. Content delivered inline is bounded. Above a size the implementation sets, the file degrades to a note of the same shape — named, with its content stated unavailable — rather than being sent truncated. The note MUST give its own reason, distinct from an undeclared modality.
3. A file the model cannot open stays reachable through the agent's capabilities.
4. A file's MIME type is derived by the implementation, from the file's name and, where the name does not say, from its first bytes. It is never taken from the caller, and never stored on a message.

## Staging

An implementation MAY let a caller upload files before the task that will receive them exists, so that a task's first input can hand them over. A staged file is placed in the task's `task://` scope by the request that creates the task or gives it input, and by no other request. Placing it needs `task` in the agent's mount; without it the input MUST be refused. Anything staged and never placed SHOULD be removed after a bounded time.

## Using content in CEL conditions

Capability middleware and agent [guardrails](middleware.md) can test a message in an `assert` or `condition` with ordinary CEL. `attachments` is absent when no file was handed over, so guard it with `has()`:

- **Require prose:** `size(context.input[0].data.message) > 0`
- **Bound the prose:** `size(context.input[0].data.message) < 10000`
- **Require a file:** `has(context.input[0].data.attachments) && size(context.input[0].data.attachments) > 0`
- **Restrict what was handed over:** `!has(context.input[0].data.attachments) || context.input[0].data.attachments.all(f, f.endsWith(".pdf"))`
