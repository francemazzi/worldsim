# ADR 021 — One package with enforced boundaries

- **Status**: Accepted
- **Date**: 2026-12-28
- **Supersedes**: —
- **Related**: [issue 69](https://github.com/francemazzi/worldsim/issues/69), RM-071, [ADR 015](./015-quality-gates-and-releases.md)

## Context

[Issue 69](https://github.com/francemazzi/worldsim/issues/69) asks to plan separate packages (`@worldsim/economy`, `@worldsim/research`, `@worldsim/studio` and others), so that vertical features do not grow the core, and to take Studio out first because it is the heaviest optional part.

We measured what a new user installs: `npm pack`, then `npm install --ignore-scripts` in an empty project, on 2026-12-28 with macOS arm64. It takes **186 MB**.

| What | Takes | Needed by |
|---|---|---|
| `pdf-parse` and what only it needs | 82 MB | Rules in PDF files |
| `@langchain/core`, `@langchain/langgraph` and what only they need | 62 MB | Every agent |
| `openai` | 20 MB | The default model adapter |
| WorldSim itself, source maps included | 8 MB | — |
| of which the source of six domain plugins and the ledger | 0.1 MB | Worlds that use them |
| `socket.io` and what only it needs | 6 MB | Studio and the streaming server |

So Studio is 3% of an installation and the domain plugins are close to nothing. A PDF reader that most worlds never open is 44%.

## Options

1. **Separate packages now.** Clear ownership and separate versions. Every release becomes several, each combination of versions has to be tested, users have more to install and to align, and the installation gets 3% smaller. It also needs an npm organisation, which only the maintainer can create.
2. **One package, with boundaries checked in CI and heavy optional parts as optional peer dependencies.** It works like this for the databases already. The code stays ready to be split.
3. **Nothing.** The core slowly starts to depend on domains.

## Decision

**Accepted 2026-12-28.** The maintainer asked the coding agent to choose on their behalf ([D-020](../DECISIONS.md)).

Option 2:

- WorldSim stays one package, `worldsim`, with `worldsim/federation` as its only sub-path;
- the core does not import domain plugins, scenarios, the short API, the streaming server, Studio or the command line. Lint fails if it does. Types are allowed;
- `pdf-parse` becomes an optional peer dependency from 2.0. Who loads rules from a PDF installs it, and the error says how;
- the package check in CI fails when a first installation grows over a limit.

We look at this again when one of these is true: a domain needs a heavy dependency of its own, someone else maintains a domain, or a domain has to be released at another pace than the engine.

## Consequences

- A first installation takes 102 MB instead of 186.
- Worlds with rules in PDF files need one more `npm install` when they move to 2.0.
- Domain plugins stay exported from `worldsim`, so no import changes.
- The plugins the engine itself starts (needs, privacy, federation, finite resources) are part of the core.
- If the split comes, the lint rule already says where to cut.

## Done when

- The packed library installs and runs without the PDF reader, and reads a PDF with it.
- Lint fails on an import from the core to a domain or to Studio.
- The installed size is checked in CI.
