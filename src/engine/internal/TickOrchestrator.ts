import type { AgentAction } from "../../types/AgentTypes.js";
import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";
import {
  evaluationOf,
  strictest,
  withActionIds,
  type EvaluationResult,
  type IdentifiedAction,
} from "../../agents/internal/verdicts.js";
import { ControlEventApplier } from "./ControlEventApplier.js";
import type { InterventionScheduler } from "./InterventionScheduler.js";
import type { TimelineMetadata } from "../../types/TimelineTypes.js";
import { createStimulusId } from "../../perception/StimulusBus.js";
import type { Stimulus } from "../../types/StimulusTypes.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TickOrchestrator {
  constructor(
    private runtime: WorldEngineRuntime,
    private controlEventApplier: ControlEventApplier,
    private interventions: InterventionScheduler,
    private logEvent: (type: string, agentId: string, payload: unknown, metadata?: TimelineMetadata) => void,
  ) {}

  async runLoop(): Promise<void> {
    const maxTicks = this.runtime.config.maxTicks ?? Infinity;
    const interval = this.runtime.config.tickIntervalMs ?? 0;

    while (
      this.runtime.status === "running"
      && this.runtime.clock.current() < maxTicks
    ) {
      await this.executeTick();
      if (interval > 0) await sleep(interval);
    }

    if (this.runtime.status === "running") {
      this.runtime.status = "stopped";
      await this.runtime.pluginRegistry.runHook(
        "onWorldStop",
        this.runtime.context,
        this.runtime.eventLog.toArray(),
      );
    }
  }

  async executeTick(): Promise<void> {
    await this.settleStatusHooks();
    const tick = this.runtime.clock.increment();
    this.runtime.messageBus.newTick(tick);
    this.runtime.stimulusBus.newTick(tick);
    this.runtime.context.tickCount = tick;
    this.runtime.llmPool.setTick(tick);

    // Federation: drain inbound envelopes BEFORE plugin/tick hooks so any
    // arriving messages are visible to active agents during this tick.
    if (this.runtime.federationBus) {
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
            if (percepts.length > 0) return true;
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
      })
      .sort((a, b) => {
        const aMsgs = this.runtime.messageBus.getMessageCount(a.id, tick);
        const bMsgs = this.runtime.messageBus.getMessageCount(b.id, tick);
        return bMsgs - aMsgs; // More messages = higher priority
      });

    const allActions: AgentAction[] = [];

    this.runtime.messageBus.startAgentPhase();

    // Execute agents through batch executor with concurrency limit
    const tasks = activePersonAgents.map((agent) => {
      return async () => {
        const actions = await agent.tick(
          this.runtime.context,
          this.runtime.rulesContext!,
        );
        return actions;
      };
    });

    const results = await this.runtime.batchExecutor.executeSettled(tasks);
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

    const transformedActions: IdentifiedAction[] = [];
    for (const action of withActionIds(allActions)) {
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
      transformedActions.push({ ...transformed, actionId: action.actionId });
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
      // Tick the needs tracker for every active agent (decay/regen).
      for (const agent of activePersonAgents) {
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

    // Batch decay/prune relationships for all active agents (single pass)
    if (this.runtime.config.graphStore) {
      const agentIds = activePersonAgents.map((a) => a.id);
      await this.runtime.neighborhoodManager.decayAndPruneBatch(
        agentIds,
        tick,
        this.runtime.config.graphStore,
      );
    }

    if (this.runtime.controlAgents.length > 0 && transformedActions.length > 0) {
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
  }

  private async settleStatusHooks(): Promise<void> {
    await Promise.all(this.runtime.statusHooks.splice(0));
  }

  /** Asks every control agent, and logs one outcome per action: the strictest. */
  private async evaluate(actions: IdentifiedAction[]): Promise<void> {
    const evaluations: EvaluationResult[] = [];
    for (const controlAgent of this.runtime.controlAgents) {
      if (!controlAgent.isActive) continue;
      evaluations.push(...await controlAgent.evaluateActions(
        actions,
        this.runtime.context,
        this.runtime.rulesContext!,
        this.runtime.config.controlSamplingRate,
      ));
    }
    for (const action of actions) {
      const { verdict, reason, suggestion } =
        strictest(evaluations.filter((evaluation) => evaluation.actionId === action.actionId))
        ?? evaluationOf(action, "not_evaluated", { reason: "no control agent was at work" });
      const outcome = verdict === "approved" || verdict === "not_evaluated" ? "executed" : verdict;
      this.logEvent(`action:${outcome}`, action.agentId, {
        actionId: action.actionId,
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
