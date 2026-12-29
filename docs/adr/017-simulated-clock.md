# ADR 017 — How long a tick lasts

- **Status**: Accepted
- **Date**: 2026-12-28
- **Supersedes**: —
- **Related**: [issue 29](https://github.com/francemazzi/worldsim/issues/29), RM-062, RM-063, RM-085, [ADR 009](./009-reproducible-runs.md)

## Context

A tick has no declared length. Different parts of the code assume different ones:

- hourly limits on actions and tokens renew every 60 ticks, so a tick is one minute. The value is hard-coded in `ActivityScheduler.recordAction` and `TokenBudgetTracker.resetAllTicks`, and the engine never passes another one;
- needs change by a rate per tick, sleep hours are in ticks, and both leave the length open;
- memory consolidation counts `retentionDays` on the computer's clock, so nothing gets old in a run that lasts a few minutes, however much time passes in the world.

`tickIntervalMs` is only the real wait between two ticks. [Issue 29](https://github.com/francemazzi/worldsim/issues/29) asks to keep the two apart. What does not need this decision is already fixed: needs advance for every agent, and only sleep hours count as sleep.

## Options

1. **One world setting, `tickMinutes`, default 1.** Hourly limits renew after `60 / tickMinutes` ticks. Rates per tick stay per tick. Simple, but a world that changes the length must also rewrite every rate.
2. **`tickMinutes`, and rates that follow it.** `decayPerTick`, `regenPerTick` and the recovery during sleep are read as the change in one simulated minute and multiplied by `tickMinutes`. Changing the length then keeps the physiology. With the default nothing changes, but the names say "per tick" and mean "per minute" in the other worlds.
3. **New names with units.** `changePerHour` for needs, sleep hours as times of day. The clearest, and it breaks every scenario with needs or schedules, so it belongs in 2.0.

## Decision

**Accepted 2026-12-28.** The maintainer asked the coding agent to choose on their behalf ([D-013](../DECISIONS.md)). The memory part is simpler than first proposed: every memory already stores its tick, so no persisted format changes.


Option 2 in 1.x and option 3 in 2.0. Values of the world use simulated time: hourly limits, needs, sleep, how long messages wait, how old a memory is. Telemetry, timeouts and the limits of the model provider keep real time.

**Note, 2026-12-30** ([D-025](../DECISIONS.md)): option 3 does not ship in 2.0. The new names come in a 2.x version (RM-085), beside the old ones, which keep working, so no scenario breaks.

## Consequences

- A tick can be an hour or a day without touching the rates.
- Needs move in larger steps in long ticks, and an agent can pass a threshold by a lot before it can react.
- The age of a memory comes from its tick once `tickMinutes` is set. Without it, retention keeps following the computer's clock, because worlds that run for real days may count on that.
- Settings whose names say "ticks" but that describe the world (sleep hours, cooldown, how long a private message waits) are read in simulated minutes too. A wait never becomes shorter than one tick. Settings that describe the run (`maxTicks`, `atTick`, `initiativeInterval`) stay in ticks.
- Existing worlds keep their behaviour with the default.

## Done when

- Ten ticks of one minute and one tick of ten minutes give the same needs.
- An hourly limit renews after six ticks of ten minutes.
- Memory retention follows the time of the world, in memory and in the shipped stores.
