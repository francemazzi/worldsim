# Security policy

## Report a vulnerability

Please report vulnerabilities privately, not in a public issue, discussion or pull request:

**[Report a vulnerability](https://github.com/francemazzi/worldsim/security/advisories/new)**

You need a GitHub account. The report is visible only to you and the maintainers, and the discussion, the fix and the advisory stay in the same place until they are published.

It helps to include:

- the WorldSim version, the Node.js version and the part involved, such as Studio, the streaming server, federation or a tool;
- what an attacker can do, and what access they need first;
- the smallest example that shows it.

Leave out real API keys, tokens and personal data: use made-up values.

## Supported versions

Fixes go into the latest version published on [npm](https://www.npmjs.com/package/worldsim). Older versions do not receive separate fixes.

## What WorldSim protects, and what is up to you

[ADR 016](./docs/adr/016-trust-boundaries.md) describes the boundaries. In short, a way around any of these is a vulnerability:

- Studio and the streaming server accept only the local machine, unless a host and a token are set;
- someone who calls Studio cannot redirect the provider key of the host, start programs or read files outside the working folder;
- agents, tools and federated worlds cannot forge the events that pause, resume or stop agents;
- a world accepts messages only from its configured peers.

These remain the responsibility of whoever runs a simulation:

- **The token.** Whoever has it has full control. Use HTTPS outside a trusted network: see the [Studio guide](./docs/guide/studio.md#who-can-connect).
- **The federation transport.** Envelopes are not signed, so only trusted worlds may publish on it: see [federation](./docs/federation.md#trust-between-worlds).
- **Your own code and configuration**, including plugins, tools and MCP servers, which run with the permissions of your process.
