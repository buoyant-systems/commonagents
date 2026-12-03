---
id: bundle
sidebar_position: 4
title: Bundle
description: The Bundle format for distributing and importing Common Agent resources.
---

# Bundle

A bundle is a portable, self-describing collection of Common Agent resources encoded as a **multi-document YAML file**. Bundles are the standard format for distributing and importing agents, tools, and schedules.

Documents within a bundle are separated by `---`.

## Format

The optional first document is a **Bundle Descriptor** with `kind: commonagents.info/v1/bundledescription`. All subsequent documents are resource manifests.

```yaml
kind: "commonagents.info/v1/bundledescription"
name: "My Agent Bundle"
description: |
  # My Agent Bundle
  A collection of agents and tools for common workflows.
author: "Acme Corp"
version: "1.0.0"
url: "https://github.com/acme/agents"
templateVariables:
  - name: "owner"
    description: "GitHub organisation or user"
    required: true
  - name: "default_branch"
    description: "Branch to operate on"
    default: "main"
---
kind: "commonagents.info/v1/agent"
name: "coder_agent"
description: "An autonomous software engineering agent."
prompt: |
  You are an expert software engineer...
capabilities:
  github_file: "*"
---
kind: "commonagents.info/v1/tool"
name: "github_file"
description: "Reads files in a GitHub repository."
stateless_http:
  base_url: "https://api.github.com/repos/{template.owner}/project"
actions:
  - name: read_file
    description: "Read one file from the repository."
    parameters:
      type: object
      properties:
        path:
          type: string
          description: "The file's path in the repository."
      required: [path]
    execute:
      stateless_http:
        method: GET
        url: "/contents/{parameters.path}"
        query:
          ref: "{template.default_branch}"
```

## Bundle Descriptor

If a descriptor document is present, the runtime treats it as bundle metadata and requires it to be the first document.

| Field | Type | Required | Description |
|---|---|---|---|
| `kind` | string | ✅ | Identifies this document as a bundle descriptor. A value other than `"commonagents.info/v1/bundledescription"` is not defined by this specification |
| `name` | string | ✅ | Display name of the bundle |
| `description` | string | | Markdown description of the bundle |
| `author` | string | | Who created or maintains the bundle |
| `version` | string | | Semver version string |
| `url` | string | | Link to the bundle homepage or repository |
| `templateVariables` | [`TemplateVariable[]`](#template-variables) | | Parameters the bundle collects from the user and substitutes into its resource documents at import time |

### Template Variables

A bundle may parameterise its resource documents with **template variables**. Each variable is declared in the descriptor's `templateVariables` list and referenced from any resource document with a `{template.<name>}` token. When the bundle is imported, the runtime collects a value for each variable and substitutes it into the documents **before they are validated or stored** — no `{template.<name>}` token survives into the persisted resource.

Template variables are for non-secret configuration only (organisation, repository, region, base URL). Secrets are provided through connections, not template variables.

Each `TemplateVariable` has the following fields:

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | ✅ | The variable identifier, referenced as `{template.<name>}` |
| `description` | string | | Help text shown to the user when collecting a value |
| `default` | string | | Value used when the user provides none |
| `required` | bool | | When `true`, the import fails unless a value is provided or a `default` is set |

Substitution rules:

- The token grammar is `{template.<name>}`. It shares the single-brace form of [CEL template interpolation](../reference/cel.md), but a `{template.*}` token is resolved entirely at **import time** — it is never a runtime interpolation root.
- Substitution applies to every resource document; the descriptor document itself is never substituted.
- Substitution happens before the bundle is validated, and before any preview of the import is shown. What is validated and previewed is what is imported.
- A `{template.<name>}` token whose name is not declared in `templateVariables` fails the import.
- A `required` variable with neither a provided value nor a `default` fails the import.

## Resource Documents

For each document after the descriptor, the runtime attempts to load it as a resource manifest using its `kind` field. Documents with unrecognised `kind` values are silently skipped.

| Kind | Description |
|---|---|
| `commonagents.info/v1/agent` | Agent definition |
| `commonagents.info/v1/tool` | Tool definition |
| `commonagents.info/v1/schedule` | Schedule definition |

A resource in a bundle carries no location. Where it is stored is decided by the import.

### Version suffixes

A version names content the destination may not hold, so a bundle MUST NOT carry one.

1. An implementation MUST refuse an import whose resources carry a version suffix on a capability key, naming the key.
2. Export MUST strip any version suffix from a capability key, so the exported bundle references whatever is current where it is imported.

### Schedules

1. Export MUST NOT include schedules. A schedule belongs to its owner.
2. Import MUST accept schedule documents. The importing user becomes the owner of each imported schedule, whatever `owner` the document gives.
3. A schedule document whose `name` matches a schedule the importer already owns updates that schedule. Otherwise it creates a new one. Another user's schedule of the same name is never changed.
4. A schedule document carries no `id`. The runtime identifies a schedule by an `id` it assigns when it creates the schedule.

## Importing

1. **A bundle is self-contained.** It carries a document for every capability its agents grant, except a tool the implementation provides. A bundle that grants a tool it does not carry, where the destination has no tool of that name and the implementation provides none, MUST be refused. A tool the bundle carries takes precedence over a provided tool of the same name.
2. **Every resource is checked before any is written.** An import applies the same checks to each resource as a direct write of it would. A reference to another resource in the same bundle resolves against the bundle. If any resource fails a check, the import MUST be refused and nothing written, and the refusal SHOULD list every failure.
3. **Importing grants no consent.** A tool written by an import has no consent for the connections it uses. A task using one asks for consent as it would for any tool.

An implementation MAY split an import into a preview and a confirmation. Where it does, the confirmation MUST apply exactly what the preview showed: the implementation derives the import again from the same input, and refuses the confirmation, writing nothing, if the result differs from what was previewed.

## Rules

1. A bundle may contain zero or one descriptor document.
2. When present, the descriptor is the first document.
3. The descriptor `name` field is required; all other fields are optional.
4. Bundles without a descriptor are valid — they are a plain collection of resources.

## Size Limits

Runtimes SHOULD enforce reasonable limits to prevent abuse. The following are recommended defaults:

| Limit | Recommended value |
|---|---|
| Max bundle size (remote fetch) | 10 MB |
| Max bundle size (direct upload) | 2 MB |
| Max documents per bundle | 200 |
| Max single document size | 512 KB |
