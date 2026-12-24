# ADR 005 — Track decisions, audits and work in the repository

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: AUD-043, AUD-044

## Context

The repository had one ADR, no list of open questions, and a phase-based roadmap that marked areas as "Done" even where they do not work (the benchmark suite, for example). Decisions lived in pull requests and commit messages. The maintainer asked for a system of ADRs, decisions, docs and a better roadmap that tracks everything.

## Options

1. **GitHub issues and projects only.** Good for discussion. Decisions and evidence are not versioned with the code, and offline tools and coding agents do not see them.
2. **Markdown in the repository, with stable IDs.** Versioned, reviewable in pull requests, readable by people and agents. Needs discipline to stay current.
3. **An external tool.** Richer views, but a second source of truth.

## Decision

Option 2. Each kind of information has one home:

| What | Where | ID |
|---|---|---|
| Decision status, small decisions, open questions | [`docs/DECISIONS.md`](../DECISIONS.md) | `D-nnn`, `OQ-nnn` |
| Reasoning behind costly decisions | `docs/adr/` | ADR number |
| Planned work and its status | [`docs/ROADMAP.md`](../ROADMAP.md) | `RM-nnn` |
| Findings, as a dated snapshot | `docs/audits/` | `AUD-nnn` |
| Competitors and literature, with read date | `docs/research/` | — |

GitHub issues remain the place for bug reports and discussion. An issue that becomes planned work is linked from a roadmap item.

## Consequences

- Every roadmap item says why it exists (finding or issue), which decision it needs and how to tell it is done.
- Audits are snapshots and are not updated afterwards; progress is tracked in the roadmap.
- `docs/` is published to the documentation site, so nothing there may contain private information or steps to exploit an unfixed vulnerability.

## Done when

- The register, the roadmap and the first audit exist and link to each other.
- `CONTRIBUTING.md` and `AGENTS.md` say how to keep them current.
