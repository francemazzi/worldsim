import { startTick } from "../worldScope.js";
import type { AgentAction } from "../../types/AgentTypes.js";
import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";
import {
  evaluationOf,
  withActionIds,
  type IdentifiedAction,
} from "../../agents/internal/verdicts.js";
import { askControlAgents } from "./askControlAgents.js";
import { ControlEventApplier } from "./ControlEventApplier.js";
import { recordWorldState } from "./journalWorld.js";
import type { InterventionScheduler } from "./InterventionScheduler.js";
import type { TimelineMetadata } from "../../types/TimelineTypes.js";
import { createStimulusId } from "../../perception/StimulusBus.js";
import type { Stimulus } from "../../types/StimulusTypes.js";

export class TickOrchestrator {
  constructor(
    private runtime: WorldEngineRuntime,
    private controlEventApplier: ControlEventApplier,
    private interventions: InterventionScheduler,
    private logEvent: (type: string, agentId: string, payload: unknown, metadata?: TimelineMetadata) => void,
  ) {}

  async executeTick(): Promise<void> {
    await this.settleStatusHooks();
    const tick = this.runtime.clock.increment();
    const { journal } = this.runtime;
    const startedAt = await this.beginTick(tick);
    journal?.record("tick:start", { facts: { startedAt: startedAt.toISOString() } });
    this.runtime.messageBus.newTick(tick, startedAt);
    this.runtime.stimulusBus.newTick(tick);
    this.runtime.context.tickCount = tick;
    this.runtime.llmPool.setTick(tick);

    // Federation: drain inbound envelopes BEFORE plugin/tick hooks so any
    // arriving messages are visible to active agents during this tick.
    if (this.runtime.federationBus) {
      this.runtime.federationBus.hold();
      await this.runtime.federationBus.drainInbound(tick);
    }

    // Realistic Simulation: emit entity background stimuli (smell, ambient
    // sound, signal sources). Stimuli emitted here are visible to all
    // perceivers from this tick onward.
    if (this.runtime.perceptionEnabled) {
      await this.emitEntityStimuli(tick);
    }

    await this.runtime.pluginRegistry.runHook(
      "onWorldTick",
      tick,
      this.runtime.context,
    );

    for (const handler of this.runtime.tickHandlers) {
      try {
        handler(tick);
      } catch {
        // ignore tick handler errors
      }
    }

    // After the hooks, so that they can still declare one for this tick.
    await this.interventions.applyDue(tick);

    // Reset per-tick token counters
    this.runtime.tokenBudgetTracker.resetAllTicks(tick);
    for (const agent of this.runtime.agentRegistry.list()) agent.resumeAfterRenewal(tick);

    // Cleanup stale conversations
    this.runtime.conversationManager.tickCleanup(tick);

    // Reset neighborhood cache for this tick
    this.runtime.neighborhoodManager.resetTickCache(tick);

    // Filter active agents, applying world-level active-set scheduling
    const defaultRatio = this.runtime.config.defaultActiveTickRatio;
    const perceptionEnabled = this.runtime.perceptionEnabled;
    const activePersonAgents = this.runtime.personAgents
      .filter((a) => {
        if (!a.isActive) return false;

        // Agents with pending messages always run (they have stimulus)
        if (this.runtime.messageBus.getMessageCount(a.id, tick) > 0) return true;

        // In perception mode, agents that perceive something (anything)
        // bypass the activity ratio gate so reactions are not silently
        // dropped. Salience-based filtering happens later in the agent.
        if (perceptionEnabled) {
          for (const retainedTick of this.runtime.stimulusBus.getRetainedTicks()) {
            if (retainedTick > tick) continue;
            const percepts = this.runtime.perceptionEngine.perceiveFor(
              a.id,
              this.runtime.stimulusBus,
              retainedTick,
            );
            if (percepts.some(({ stimulus }) => this.runtime.stimulusBus.isNoticeable(stimulus, tick))) return true;
          }
        }

        // Apply world-level defaultActiveTickRatio for agents without their own schedule
        if (defaultRatio != null && defaultRatio < 1.0) {
          if (!this.runtime.activityScheduler.shouldActivate(a.id, tick, {
            activeTickRatio: defaultRatio,
          })) {
            return false;
          }
        }

        return true;
      });

    this.runtime.replay?.check();
    const allActions: AgentAction[] = [];

    this.runtime.messageBus.startAgentPhase();
    this.runtime.stimulusBus.startAgentPhase();

    const results = await this.runtime.turnStage.run(tick, activePersonAgents, (agent) =>
      agent.tick(this.runtime.context, this.runtime.rulesContext!));
    for (const result of results) {
      if (result.status === "fulfilled") {
        allActions.push(...result.value);
      } else {
        const agent = activePersonAgents[result.index];
        this.logEvent("agent:error", agent?.id ?? "unknown", {
          error: result.error.message,
        });
      }
    }

    this.runtime.replay?.check();

    // In enforce mode the gate has already transformed, judged and logged every action.
    const enforced = this.runtime.config.governance?.mode === "enforce";
    const transformedActions: IdentifiedAction[] = enforced ? withActionIds(allActions) : [];
    for (const action of enforced ? [] : withActionIds(allActions)) {
      const transformed = await this.runtime.pluginRegistry.runHookWithTransform(
        "onAgentAction",
        action,
        {
          agentId: action.agentId,
          status: "running",
          currentMessages: [],
          loopCount: 0,
          ephemeralMemory: { worldId: this.runtime.context.worldId },
        },
      ) as AgentAction;
      // A plugin may return a new object, but it is still the same action.
      const recorded = { ...transformed, actionId: action.actionId };
      transformedActions.push(recorded);
      // Without a gate the action took effect during the turn of its agent.
      await this.runtime.pluginRegistry.runCommittedHooks(recorded, this.runtime.context);
    }

    // Realistic Simulation: feed every speech stimulus from this tick into
    // the topic tracker so subsequent ticks can frame replies as part of
    // the same thread.
    if (this.runtime.perceptionEnabled) {
      for (const stim of this.runtime.stimulusBus.getForTick(tick)) {
        if (stim.kind !== "speech") continue;
        const topicId = this.runtime.topicTracker.ingest(stim);
        if (topicId) stim.topicId = topicId;
      }
      // Time passes for everyone in the world, whether they acted, were skipped or are paused.
      for (const agent of this.runtime.personAgents) {
        const needs = this.runtime.needsTracker.tick(agent.id);
        if (needs) {
          const transformed = await this.runtime.pluginRegistry.runNeedsTickHooks(
            agent.id,
            needs,
            this.runtime.context,
          );
          this.runtime.needsTracker.set(agent.id, transformed);
        }
      }
    }

    // Every agent, active or not: relationships age with the world.
    if (this.runtime.config.graphStore) {
      const agentIds = this.runtime.personAgents.map((a) => a.id);
      await this.runtime.neighborhoodManager.decayAndPruneBatch(
        agentIds,
        tick,
        this.runtime.config.graphStore,
      );
    }

    if (enforced) {
      // Nothing left to judge.
    } else if (this.runtime.controlAgents.length > 0 && transformedActions.length > 0) {
      await this.evaluate(transformedActions);
    } else {
      for (const action of transformedActions) {
        this.logEvent("action:executed", action.agentId, {
          actionId: action.actionId,
          actionType: action.actionType,
          payload: action.payload,
        }, action.metadata);
      }
    }

    await this.runtime.pluginRegistry.runActionHooks(
      transformedActions,
      this.runtime.context,
      (action) => ({
        agentId: action.agentId,
        status: "running",
        currentMessages: [],
        loopCount: 0,
        ephemeralMemory: { worldId: this.runtime.context.worldId },
      }),
      { skipPerAction: true },
    );

    for (const ca of this.runtime.controlAgents) {
      if (ca.isActive) {
        await ca.tick(this.runtime.context, this.runtime.rulesContext!);
      }
    }

    await this.controlEventApplier.apply(tick);
    await this.settleStatusHooks();
    await this.runtime.pluginRegistry.runHook("afterTick", tick, this.runtime.context);
    if (journal) {
      await recordWorldState(this.runtime, journal);
      this.runtime.replay?.finish();
      journal.record("tick:end");
      await journal.flush();
    }
    this.runtime.federationBus?.release();
  }

  /** Returns when the tick starts: now, or when it did in the run that this one repeats. */
  private async beginTick(tick: number): Promise<Date> {
    const { replay, scope, runId, config } = this.runtime;
    await replay?.begin(tick);
    if (replay && !replay.active) {
      scope.runId = runId;
      scope.seed = config.seed ?? scope.seed;
    }
    const startedAt = replay?.active ? replay.startedAt : new Date();
    startTick(scope, tick, startedAt);
    return startedAt;
  }

  async settleStatusHooks(): Promise<void> {
    await Promise.all(this.runtime.statusHooks.splice(0));
  }

  /** `observe` mode: logs one outcome per action. The actions have already taken effect. */
  private async evaluate(actions: IdentifiedAction[]): Promise<void> {
    const answers = await askControlAgents(this.runtime, actions, this.runtime.config.controlSamplingRate);
    for (const action of actions) {
      const { verdict, reason, suggestion } =
        answers.get(action.actionId)
        ?? evaluationOf(action, "not_evaluated", { reason: "no control agent was at work" });
      const outcome = verdict === "approved" || verdict === "not_evaluated" ? "executed" : verdict;
      this.logEvent(`action:${outcome}`, action.agentId, {
        actionId: action.actionId,
        actionType: action.actionType,
        payload: action.payload,
        verdict,
        ...(reason ? { reason } : {}),
        ...(suggestion ? { suggestion } : {}),
      });
    }
  }

  /**
   * Walks the entity registry and publishes a stimulus per declared,
   * enabled emitter that fires on the current tick. Cheap when no
   * entities have emitters.
   */
  private async emitEntityStimuli(tick: number): Promise<void> {
    for (const entity of this.runtime.entityRegistry.values()) {
      if (!entity.emitters || entity.emitters.length === 0) continue;
      for (const emitter of entity.emitters) {
        if (emitter.enabled === false) continue;
        const period = emitter.everyNTicks ?? 1;
        if (period <= 0) continue;
        if (tick % period !== 0) continue;
        const stim: Stimulus = {
          id: createStimulusId(),
          kind: emitter.kind,
          channel: emitter.channel,
          source: { kind: "entity", id: entity.id },
          tick,
          intensity: emitter.intensity ?? 0.5,
          payload: emitter.payload ?? {},
          ...(emitter.rangeKm != null ? { rangeKm: emitter.rangeKm } : {}),
          ...(entity.position ? { position: entity.position } : {}),
        };
        const transformed = await this.runtime.pluginRegistry.runStimulusEmitHooks(
          stim,
          this.runtime.context,
        );
        if (!transformed) continue;
        this.runtime.stimulusBus.publish(transformed);
      }
    }
  }
}
