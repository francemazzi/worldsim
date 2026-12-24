import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { blockOutboundNetwork, type NetworkGuard } from "../../scripts/lib/networkGuard.mjs";

describe("blockOutboundNetwork", () => {
  let guard: NetworkGuard | undefined;
  afterEach(() => guard?.restore());

  it("refuses and records fetch and http requests", async () => {
    guard = blockOutboundNetwork();

    // 192.0.2.0/24 is reserved for documentation, so nothing answers even if the guard fails.
    await expect(fetch("http://192.0.2.1/")).rejects.toThrow();
    await expect(
      new Promise((resolve, reject) => http.get("http://192.0.2.1:8080/", resolve).on("error", reject)),
    ).rejects.toThrow("Outbound network is blocked: 192.0.2.1:8080");

    expect(guard.blocked).toEqual(["192.0.2.1:80", "192.0.2.1:8080"]);
  });

  it("records an attempt even when the caller swallows the error", async () => {
    guard = blockOutboundNetwork();
    await fetch("https://api.example.com/v1").catch(() => undefined);
    expect(guard.blocked).toEqual(["api.example.com:443"]);
  });

  it("allows loopback", async () => {
    const server = http.createServer((_request, response) => response.end("ok"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    guard = blockOutboundNetwork();

    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(await response.text()).toBe("ok");
    expect(guard.blocked).toEqual([]);

    server.closeAllConnections();
    server.close();
  });
});
