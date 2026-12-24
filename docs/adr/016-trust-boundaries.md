# ADR 016 — Trust boundaries for Studio, streaming, federation and control events

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-003, RM-021, AUD-030, AUD-031, AUD-032, AUD-034, ADR 001

## Context

Studio and the streaming server were built as local development tools, but they accept connections from outside the machine and do not authenticate. Control events travel on the same bus agents write to. Federation trusts what an envelope says about its sender. ADR 001 requires a trusted network or TLS, but that requirement is not documented where users set up a transport.

## Options

1. **Document "local use only".** Does not protect anyone who misses the note.
2. **Secure defaults.** Local by default; anything else needs explicit configuration.
3. **Full user management.** Belongs in an application built on the library.

## Decision

Option 2:

- servers bind to loopback, allow only their own origin and require a token when exposed;
- a caller can never influence how provider credentials held by the host are used;
- control events use an internal channel that agents, tools and peers cannot address;
- federation accepts envelopes only from configured peers, validates identifiers, drops duplicates and limits queue size;
- tool output is untrusted data, with timeouts, size limits and allowlists for outbound requests.

## Consequences

- Users who reach Studio from another machine must set a host and a token.
- A `SECURITY.md` with a private reporting channel is needed (OQ-006).

## Done when

- Tests cover a request without a token, a foreign origin, a forged control event and a malformed envelope, and all of them are refused without stopping the run.
