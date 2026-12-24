# Architecture Decision Records

An ADR records one decision that is costly to reverse: the context, the options, the choice and its consequences.
The status of every ADR is listed in the [decision register](../DECISIONS.md), which also holds open questions.

## When to write one

Write an ADR when a change does at least one of these:

- changes a public API, a config default, a persisted format or a wire format;
- changes what agents perceive, remember or are allowed to do;
- changes what a published metric, chart or claim means;
- adds a required dependency or an external service;
- picks one of several workable designs that others will build on.

Bug fixes that restore documented behaviour do not need one. Small project choices go in the register as a `D-nnn` line.

## How

1. Copy [template.md](./template.md) to `NNN-short-title.md`, using the next free number.
2. Open it as **Proposed**, with real options and a recommendation, and add it to the register.
3. The maintainer accepts or rejects it. Only then does the status change, in the ADR and in the register together.
4. Link the ADR from the [roadmap](../ROADMAP.md) item that implements it.

## Statuses

| Status | Meaning |
|---|---|
| Proposed | Written up, waiting for the maintainer. Not binding. |
| Accepted | In force. Code and docs must follow it, or a roadmap item must track the gap. |
| Rejected | Considered and declined. Kept for the reasoning. |
| Superseded by NNN | Replaced. The text stays as it was. |

An accepted ADR is not rewritten. To change the decision, write a new ADR that supersedes it. Typos and broken links can be fixed in place.

## Numbering

Numbers are never reused. [ADR 001](./001-federation-model.md) reserves 002 (transport ordering), 003 (`globalAgentId` migration) and 004 (directory permissions), so new records start at 005.
