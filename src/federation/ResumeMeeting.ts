import { randomUUID } from "node:crypto";
import { fingerprint } from "../journal/fingerprint.js";
import type { CrossWorldEnvelope, FederationBoundary } from "./types.js";

const DEFAULT_WAIT_MS = 60_000;

/**
 * Worlds that resume together wait for each other before anything new happens: a message sent to a
 * world that does not listen yet would be lost. Each one says where it goes on from, and answers
 * who asks.
 */
export class ResumeMeeting {
  private readonly missing: Set<string>;
  private readonly place: string;
  private finish: ((error?: Error) => void) | undefined;
  private failure: Error | undefined;

  constructor(private readonly worldId: string, private readonly boundary: FederationBoundary) {
    this.missing = new Set(Object.keys(boundary.worlds).filter((other) => other !== worldId));
    this.place = fingerprint(boundary.worlds);
  }

  async everybody(publish: (envelope: CrossWorldEnvelope) => Promise<void>): Promise<void> {
    const { waitMs = DEFAULT_WAIT_MS } = this.boundary;
    const met = new Promise<void>((resolve, reject) => {
      this.finish = (error) => { if (error) reject(error); else resolve(); };
    });
    // It can fail while the signals are being sent.
    met.catch(() => undefined);
    await Promise.all([...this.missing].map((other) => publish(this.signal(other, false))));
    this.settle();
    const timer = setTimeout(() => {
      this.finish?.(new Error(
        `World "${this.worldId}" waited ${waitMs} ms for ${[...this.missing].join(", ")}. Worlds that resume together have to be started at the same time, each with its own part of the same planFederationResume().`,
      ));
    }, waitMs);
    try {
      await met;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Gives the answer to send, if there is one. */
  receive({ fromWorldId, payload }: CrossWorldEnvelope): CrossWorldEnvelope | undefined {
    if (!Object.hasOwn(this.boundary.worlds, fromWorldId)) return undefined;
    const { place, answer } = (payload ?? {}) as { place?: unknown; answer?: unknown };
    if (place === this.place) this.missing.delete(fromWorldId);
    else {
      this.failure = new Error(
        `World "${fromWorldId}" ${place === null ? "does not resume from a common boundary" : "resumes from another boundary"} than "${this.worldId}". `
        + "Give all the worlds the result of the same planFederationResume().",
      );
    }
    this.settle();
    return answer === true ? undefined : this.signal(fromWorldId, true);
  }

  private settle(): void {
    if (this.failure) this.finish?.(this.failure);
    else if (this.missing.size === 0) this.finish?.();
  }

  private signal(to: string, answer: boolean): CrossWorldEnvelope {
    return signalOf(this.worldId, to, this.place, answer);
  }
}

/** For a world that was not resumed with the others: who asks has to know. */
export function answerWithoutBoundary({ fromWorldId, toWorldId, payload }: CrossWorldEnvelope): CrossWorldEnvelope | undefined {
  return (payload as { answer?: unknown } | null)?.answer === false ? signalOf(toWorldId, fromWorldId, null, true) : undefined;
}

function signalOf(from: string, to: string, place: string | null, answer: boolean): CrossWorldEnvelope {
  return {
    id: `resume-${randomUUID()}`, fromWorldId: from, toWorldId: to, fromAgentId: "*", toAgentId: "*", channel: "resume",
    payload: { place, answer }, sentAtTick: 0, sentAtRealTime: new Date().toISOString(),
  };
}
