---
id: schedule
sidebar_position: 5
title: Schedule
description: The Schedule manifest for triggering agents on a recurring cron cadence.
---

# Schedule

A Schedule is a persistent resource that automatically creates tasks for an agent on a recurring cadence. A task a schedule creates is the same as a task a user creates.

A schedule belongs to one user, its `owner`, and runs as that user. The runtime identifies a schedule by an `id` it assigns. Its `name` is unique among its owner's schedules.

Schedules are not versioned. Every write takes effect immediately. Deleting a schedule stops it; the tasks it created remain.

```yaml
kind: "commonagents.info/v1/schedule"
name: str

agent: str
cron: str
timezone: str | None

owner: str
inputs: object | None

enabled: bool

id: str                     # assigned by the runtime
```

## Fields

1. **`kind`** — Identifies this manifest as a Schedule. A manifest with a different `kind` value is not defined by this specification.
2. **`name`** — Unique among its owner's schedules. Two owners may each have a schedule of the same name. A name MAY be changed. A write that would give one owner two schedules of the same name MUST be rejected.
3. **`agent`** — Identifies the agent that tasks are created for. It MUST name an agent that exists when the schedule is written. Each task runs the agent's definition at the time the task is created.
4. **`cron`** — Defines when the schedule runs, as a standard 5-field cron expression (minute hour day-of-month month day-of-week). Extended 6-field (seconds) expressions are not defined by this specification. The schedule runs at most once per cron match. An implementation MAY set a minimum interval between runs and reject a `cron` whose matches are closer together.
5. **`timezone`** — When present, the cron expression is evaluated in this IANA timezone. When absent, UTC applies.
6. **`owner`** — Identifies the user the schedule runs as. It is set when the schedule is created and MUST NOT change afterwards. This user is the responsible user of every task the schedule creates, and credentials that act as the user resolve against them. Who may name an owner other than themselves is implementation-defined.
7. **`inputs`** — When present, the first input of each task the schedule creates. `message` is the task's opening message, `attachments` hands over files, and the other keys are the agent's parameters. A write MUST be rejected if `inputs` would be refused at task creation, under the same rules. `inputs` MAY be omitted when those rules accept an input carrying nothing — for example, when the agent gives `message` a default.
8. **`enabled`** — When `true`, the schedule is active and the runtime evaluates it. When `false`, the schedule is inactive. A change takes effect immediately.
9. **`id`** — Assigned by the runtime when the schedule is created. It MUST NOT change. An `id` in a write is ignored.

## Status

The runtime maintains the following read-only status fields on the schedule, not set by the caller:

```yaml
status:
  next_trigger_at: str | None      # UTC ISO 8601
  warnings: list[str] | None
```

1. **`next_trigger_at`** — The next time the schedule runs: the first cron match after its last attempt to run, or after the current time if that match has passed. It is `null` while the schedule is disabled.
2. **`warnings`** — Problems the runtime can see with the schedule now. They SHOULD be computed when the schedule is read. They SHOULD include an agent that no longer exists, `inputs` that no longer fit the agent's parameters, and a schedule whose recent runs failed or that the runtime turned off.

Status describes what is true of the schedule now. It does not list past runs. How an implementation records execution history, and whether it exposes one, is outside this specification.

## Runs

1. Each task a schedule creates records the schedule as its creator.
2. A failed attempt to create a task still counts as the schedule's attempt to run, and `next_trigger_at` moves to the next cron match. A failing schedule is not retried before then.
3. An implementation MAY turn a schedule off after repeated failures, for example after 10 in a row. It SHOULD report this in `warnings`.
4. An implementation MAY let a caller run a schedule on demand. Such a run creates a task and does not change `next_trigger_at`.

## Overlapping Execution

Schedules are time-driven, not completion-driven. A new task is created at each cron match, whether or not a task the schedule created earlier is still running.

## Bundles

A bundle carries schedules on import only; [Bundle](./bundle.md#schedules) defines how they are imported.

## Example

```yaml
kind: "commonagents.info/v1/schedule"
name: "daily_standup_summary"
agent: "standup_agent"
cron: "0 9 * * 1-5"
timezone: "Australia/Sydney"
owner: "alice@example.com"
inputs:
  message: "Generate today's standup summary from the ticket backlog."
enabled: true
```
