import { describe, it, expect, vi } from "vitest";
import { MessageBus, createMessageId } from "../../src/messaging/MessageBus.js";
import type { Message } from "../../src/messaging/Message.js";

function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: createMessageId(),
    from: "agent-a",
    to: "agent-b",
    type: "speak",
    content: "hello",
    tick: 1,
    ...overrides,
  };
}

describe("MessageBus", () => {
  it("keeps a message until it is read, and gives it once", () => {
    const bus = new MessageBus();
    bus.newTick(1);
    bus.publish(makeMsg({ to: "agent-b", tick: 1 }));
    bus.newTick(2);
    const messages = bus.getMessages("agent-b", 2);
    expect(messages).toHaveLength(1);

    bus.markRead("agent-b", messages);
    expect(bus.getMessages("agent-b", 2)).toEqual([]);
    expect(bus.getMessageCount("agent-b", 2)).toBe(0);
    bus.newTick(3);
    expect(bus.getMessages("agent-b", 3)).toEqual([]);
  });

  it("gives what agents send from the next tick, announcements too", () => {
    const bus = new MessageBus();
    bus.newTick(1);
    bus.publish(makeMsg({ to: "agent-b", content: "before", tick: 1 }));
    bus.startAgentPhase();
    bus.publish(makeMsg({ to: "agent-b", content: "during", tick: 1 }));
    bus.publish(makeMsg({ from: "agent-a", to: "*", content: "to all", tick: 1 }));
    const read = (id: string, tick: number) => {
      const messages = bus.getMessages(id, tick);
      bus.markRead(id, messages);
      return messages.map(({ content }) => content);
    };
    expect(read("agent-b", 1)).toEqual(["before"]);
    bus.newTick(2);
    expect(read("agent-b", 2)).toEqual(["during", "to all"]);
    expect(read("agent-b", 2)).toEqual([]);
    // Nobody hears itself.
    expect(read("agent-a", 2)).toEqual([]);
    // Another agent reads the announcement later, and once.
    bus.newTick(3);
    expect(read("agent-c", 3)).toEqual(["to all"]);
    expect(read("agent-c", 3)).toEqual([]);
  });

  it("limits what waits for an agent that does not read, and never what has just arrived", () => {
    const dropped: string[] = [];
    const bus = new MessageBus(undefined, { maxUnread: 2, speechTtlTicks: 3, onMessageExpired: ({ content }, reason) => dropped.push(`${content} ${reason}`) });
    bus.newTick(1);
    for (const content of ["1", "2", "3", "4"]) bus.publish(makeMsg({ to: "agent-b", content, tick: 1 }));
    expect(bus.getMessageCount("agent-b", 1)).toBe(4);
    bus.newTick(2);
    expect(bus.getMessages("agent-b", 2).map(({ content }) => content)).toEqual(["3", "4"]);
    bus.newTick(4);
    expect(bus.getMessageCount("agent-b", 4)).toBe(0);
    expect(dropped).toEqual(["1 too_many", "2 too_many", "3 too_old", "4 too_old"]);
  });

  it("publish() + getMessages() work for the current tick", () => {
    const bus = new MessageBus();
    bus.newTick(1);
    bus.publish(makeMsg({ to: "agent-b", tick: 1 }));
    bus.publish(makeMsg({ to: "agent-c", tick: 1 }));
    bus.publish(makeMsg({ to: "agent-b", tick: 1, content: "second" }));

    const msgs = bus.getMessages("agent-b", 1);
    expect(msgs).toHaveLength(2);
  });

  it("assigns monotonic intra-tick metadata and resets it on newTick()", () => {
    const bus = new MessageBus();
    bus.newTick(1);
    bus.publish(makeMsg({ to: "agent-b", tick: 1, content: "first" }));
    bus.publish(makeMsg({ to: "agent-b", tick: 1, content: "second" }));

    const tickOne = bus.getMessages("agent-b", 1);
    expect(tickOne[0]!.metadata?.tickSequence).toBe(1);
    expect(tickOne[1]!.metadata?.tickSequence).toBe(2);

    bus.newTick(2);
    bus.publish(makeMsg({ to: "agent-b", tick: 2, content: "next tick" }));

    const tickTwo = bus.getMessages("agent-b", 2);
    expect(tickTwo[0]!.metadata?.tickSequence).toBe(1);
  });

  it("orders mixed directed and broadcast messages by intra-tick time", () => {
    const bus = new MessageBus();
    bus.newTick(1);
    bus.publish(makeMsg({
      to: "agent-b",
      tick: 1,
      content: "later direct",
      metadata: { tickSequence: 2, simulatedAtOffsetMs: 2000, intraTickMs: 2000, emittedAt: "2026-01-01T00:00:02.000Z" },
    }));
    bus.publish(makeMsg({
      to: "*",
      tick: 1,
      content: "earlier broadcast",
      metadata: { tickSequence: 1, simulatedAtOffsetMs: 1000, intraTickMs: 1000, emittedAt: "2026-01-01T00:00:01.000Z" },
    }));

    expect(bus.getMessages("agent-b", 1).map((m) => m.content)).toEqual([
      "earlier broadcast",
      "later direct",
    ]);
  });

  it("shows the status messages of agents to observers, and keeps none", () => {
    const bus = new MessageBus();
    bus.newTick(1);
    bus.publish(makeMsg({ to: "world-engine", type: "system", tick: 1 }));
    bus.publish(makeMsg({ to: "agent-b", tick: 1 }));

    expect(bus.getAllMessagesForTick(1).map(({ to }) => to)).toEqual(["world-engine", "agent-b"]);
    expect(bus.getMessages("world-engine", 1)).toEqual([]);
  });

  it("broadcast() is received by all subscribers", () => {
    const bus = new MessageBus();
    bus.newTick(1);
    const handlerA = vi.fn();
    const handlerB = vi.fn();
    bus.subscribe("agent-a", handlerA);
    bus.subscribe("agent-b", handlerB);

    bus.broadcast({
      id: createMessageId(),
      from: "narrator",
      type: "observe",
      content: "event happened",
      tick: 1,
    });

    expect(handlerA).toHaveBeenCalledOnce();
    expect(handlerB).toHaveBeenCalledOnce();
  });

  it("unsubscribe() stops receiving messages", () => {
    const bus = new MessageBus();
    bus.newTick(1);
    const handler = vi.fn();
    const unsub = bus.subscribe("agent-a", handler);

    bus.publish(makeMsg({ to: "agent-a", tick: 1 }));
    expect(handler).toHaveBeenCalledOnce();

    unsub();
    bus.publish(makeMsg({ to: "agent-a", tick: 1 }));
    expect(handler).toHaveBeenCalledOnce();
  });

  describe("recipient index", () => {
    it("getMessages() returns directed + broadcast messages", () => {
      const bus = new MessageBus();
      bus.newTick(1);
      bus.publish(makeMsg({ to: "agent-b", tick: 1, content: "direct" }));
      bus.publish(makeMsg({ to: "*", tick: 1, content: "broadcast" }));
      bus.publish(makeMsg({ to: "agent-c", tick: 1, content: "other" }));

      const msgs = bus.getMessages("agent-b", 1);
      expect(msgs).toHaveLength(2);
      expect(msgs.map((m) => m.content).sort()).toEqual(["broadcast", "direct"]);
    });

    it("getMessageCount() returns correct count without materializing", () => {
      const bus = new MessageBus();
      bus.newTick(1);
      bus.publish(makeMsg({ to: "agent-b", tick: 1 }));
      bus.publish(makeMsg({ to: "agent-b", tick: 1 }));
      bus.publish(makeMsg({ to: "*", tick: 1 }));
      bus.publish(makeMsg({ to: "agent-c", tick: 1 }));

      expect(bus.getMessageCount("agent-b", 1)).toBe(3); // 2 directed + 1 broadcast
      expect(bus.getMessageCount("agent-c", 1)).toBe(2); // 1 directed + 1 broadcast
      expect(bus.getMessageCount("agent-d", 1)).toBe(1); // 0 directed + 1 broadcast
    });

    it("getMessageCount() returns 0 for unknown tick", () => {
      const bus = new MessageBus();
      expect(bus.getMessageCount("agent-a", 99)).toBe(0);
    });

    it("publishToGroup() indexes each recipient correctly", () => {
      const bus = new MessageBus();
      bus.newTick(1);
      bus.publishToGroup(
        { id: createMessageId(), from: "sender", type: "speak", content: "hi", tick: 1 },
        ["agent-a", "agent-b"],
      );

      expect(bus.getMessageCount("agent-a", 1)).toBe(1);
      expect(bus.getMessageCount("agent-b", 1)).toBe(1);
      expect(bus.getMessageCount("agent-c", 1)).toBe(0);
    });

  });

  describe("shared content", () => {
    const ids = Array.from({ length: 500 }, (_, i) => `agent-${i}`);
    const group = (projections?: Map<string, string>) => {
      const bus = new MessageBus();
      bus.newTick(1);
      const metadata = { topicId: "well", observedMessageIds: ["m0"] };
      bus.publishToGroup({ id: "m1", from: "ada", type: "speak", content: "hello", tick: 1, metadata }, ids, projections);
      return { metadata, read: (id: string) => bus.getMessages(id, 1)[0]! };
    };

    it("keeps one record for 500 recipients", () => {
      const { read } = group();
      expect(new Set(ids.map((id) => read(id).metadata)).size).toBe(1);
      expect(ids.map((id) => [read(id).to, read(id).content])).toEqual(ids.map((id) => [id, "hello"]));
    });

    it("gives a recipient its own projection and leaves the others alone", () => {
      const { read } = group(new Map([["agent-1", "(a voice)"]]));
      expect(read("agent-1").content).toBe("(a voice)");
      expect(read("agent-0").content).toBe("hello");
      expect(read("agent-2").content).toBe("hello");
    });

    it("cannot be changed by a reader, nor by the sender after publishing", () => {
      const { metadata, read } = group();
      const message = read("agent-0");
      expect(() => { message.content = "changed"; }).toThrow(TypeError);
      expect(() => { message.metadata!.topicId = "changed"; }).toThrow(TypeError);
      expect(() => { message.metadata!.observedMessageIds!.push("m9"); }).toThrow(TypeError);
      metadata.observedMessageIds.push("m9");
      expect(read("agent-1").metadata).toMatchObject({ topicId: "well", observedMessageIds: ["m0"] });
    });
  });
});
