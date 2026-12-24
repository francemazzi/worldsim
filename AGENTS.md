# Working on WorldSim with a coding agent

Setup, tests and code style are in [CONTRIBUTING.md](./CONTRIBUTING.md). These rules keep decisions and plans traceable.

## Before changing something

1. Find the item in [docs/ROADMAP.md](./docs/ROADMAP.md). If there is none, say so and propose one.
2. Read the related ADR through [docs/DECISIONS.md](./docs/DECISIONS.md). An ADR that is only **Proposed** is not a decision: ask the maintainer before building on it.
3. If the request conflicts with an accepted ADR, name the ADR and ask.

## While working

- A costly or lasting choice needs an ADR ([when and how](./docs/adr/README.md)). Agents may propose one; only the maintainer accepts it.
- Put unresolved choices in the register as `OQ-nnn` instead of deciding silently.
- A number, chart or comparison in the docs needs the command and data behind it. Say when a model was mocked or a run was not repeated.

## Before finishing

- Update the status in the roadmap and in the register, and the changelog for user-visible changes.
- Report which checks ran and which did not.
- Repository docs are in English. `docs/` is public: no secrets, personal data, client details or steps to exploit an unfixed vulnerability.
