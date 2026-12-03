---
id: intro
slug: /
sidebar_position: 1
title: Introduction
description: What the Common Agent Specification is, who it is for, and how to use it.
---

# Common Agent Specification

The **Common Agent Specification** is an open, vendor-neutral format for defining AI agents, tools, and schedules as declarative YAML manifests. An agent's capabilities, constraints and policies are declared in its manifest.

## Who is this for?

- **Runtime implementers** — build a compliant execution engine that loads and runs Common Agent manifests.
- **Operators** — configure, audit, and govern the agents a runtime runs in your environment.
- **Agent authors** — write agents and tools using the portable manifest format, knowing they will run on any compliant runtime.

## How to read this specification

Start with [Why?](./why.md) for the design rationale, then [Concepts](./concepts.md) for the mental model.

The resource pages are the normative field-level spec:

- [Agent](./resources/agent.md), [Tool](./resources/tool.md) and [Schedule](./resources/schedule.md) define the three resources.
- [Tool Runtimes](./resources/tool-runtimes.md) defines each execution backend a tool can use.
- [Mount](./resources/mount.md) defines the storage an agent's files live in.
- [Bundle](./resources/bundle.md) defines the format for distributing resources.

The Task Lifecycle pages cover runtime behaviour:

- [Task Lifecycle](./capabilities/task-lifecycle.md) covers how a task is created, runs, holds and ends.
- [Task Context](./capabilities/task-context.md) defines the task state that expressions read.
- [TaskIO](./capabilities/task-io.md) and [Content](./capabilities/content.md) define what inputs and outputs carry.
- [Middleware](./capabilities/middleware.md), [Bindings](./capabilities/bindings.md) and [Events](./capabilities/events.md) cover policy steps, fixed parameter values and inbound signals.
- [Awaiting a Task](./capabilities/awaited-tasks.md) covers calls whose result is another task's reply.
- [Task Status](./capabilities/task-status.md) defines what a consumer polls.

The [Reference](./reference/cel.md) pages cover expression syntax and the parameter pipeline. [Proposed](./proposed.md) collects designs that are not part of this version.

## Versioning

The current version of the specification uses the kind prefix `commonagents.info/v1`. Every resource manifest must declare its kind:

```yaml
kind: "commonagents.info/v1/agent"
```

## Licence

The Common Agent Specification is published by **Buoyant Systems** and licensed under [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).

You are free to implement, fork, redistribute, and build commercial products on top of this specification. You must give appropriate credit to Buoyant Systems and link to the licence.
