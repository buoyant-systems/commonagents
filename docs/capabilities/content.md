---
id: content
sidebar_position: 2
title: Content
description: Prose, and the files a message refers to — the mount references that carry everything that is not text.
---

# Content

A message's conversational content is **prose**: the `message` of its [TaskIO](./task-io.md), and nothing else. Everything else a message carries is either a value of the agent's own schema or a **file**, which lives in the agent's [mount](../resources/mount.md) and is named by reference.

A text string and a 10 GB video are therefore carried differently, and deliberately: one is written in the message, the other is put in the mount and referred to. This is a strict **pass-by-reference** paradigm for anything that is not prose.

## Bounds

`message` MUST NOT exceed **100 KB (100,000 bytes)**. Text beyond that budget IS file content: it MUST be placed in the mount and handed over as a file reference. An implementation MUST refuse oversized prose with a corrective error and never transform it implicitly — and since mounts are optional, an agent without one cannot accept text beyond the budget at all.

## File references

A file reference is a URI whose scheme is its mount root — `task://report.pdf`, `workspace://brief.pdf` — and it names a file in the **receiving agent's own mount**. There is no form that fetches from somewhere else: every object a model can see lives in the mount it reads from.

1. An **input** hands files over through the well-known `attachments` key, and through any parameter the agent declares as a file. These are the positions an implementation knows to be references, and it is what lets one be placed where the recipient can read it.
2. When content crosses a task boundary — a file forwarded to an agent a task delegates to — the implementation MUST copy the object into the recipient's mount and give the recipient a reference that resolves there. A reference outside the receiving agent's mount MUST NOT be put in front of a model.
3. An implementation resolves references in these declared positions only. A reference an agent writes **into its prose** is text: it is how an agent tells a reader which of its files to look at, and the reader fetches it from the task's own files.
4. Bytes are never carried inline. In-memory passing (`bytes: [...]`) is deliberately absent: it is what makes a message large enough to break the transports and the event history that carry it.

## Using content in CEL conditions

Because every message has the same shape, deterministic capability `conditions` and agent [guardrails](middleware.md) can assert against it with ordinary CEL:

- **Require prose:** `size(context.input[0].data.message) > 0`
- **Bound the prose:** `size(context.input[0].data.message) < 10000`
- **Require a file:** `size(context.input[0].data.attachments) > 0`
- **Restrict what was handed over:** `context.input[0].data.attachments.all(f, f.endsWith(".pdf"))`
