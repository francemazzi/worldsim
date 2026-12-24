import dgram from "node:dgram";
import dns from "node:dns";
import net from "node:net";

export interface NetworkGuard {
  /** Destinations that were refused. Check it at the end: callers may swallow the error. */
  readonly blocked: readonly string[];
  restore(): void;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/**
 * Refuses every outbound connection of this process except loopback.
 *
 * HTTP, HTTPS and `fetch` all open their sockets through `net.Socket#connect`.
 */
export function blockOutboundNetwork(): NetworkGuard {
  const blocked: string[] = [];
  const refuse = (destination: string): Error => {
    blocked.push(destination);
    return new Error(`Outbound network is blocked: ${destination}`);
  };

  const connect = net.Socket.prototype.connect;
  const send = dgram.Socket.prototype.send;
  const lookup = dns.lookup;

  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const { host, port, path } = connectTarget(args);
    if (path === undefined && !LOOPBACK.has(host)) {
      const error = refuse(`${host}:${port}`);
      process.nextTick(() => this.destroy(error));
      return this;
    }
    return Reflect.apply(connect, this, args) as net.Socket;
  } as typeof connect;

  dgram.Socket.prototype.send = function () {
    throw refuse("udp");
  } as typeof send;

  dns.lookup = ((hostname: string, ...rest: unknown[]) => {
    if (LOOPBACK.has(hostname)) return Reflect.apply(lookup, dns, [hostname, ...rest]) as void;
    const error = refuse(`dns:${hostname}`);
    const callback = rest.at(-1) as (error: Error) => void;
    process.nextTick(() => callback(error));
  }) as typeof lookup;

  return {
    blocked,
    restore() {
      net.Socket.prototype.connect = connect;
      dgram.Socket.prototype.send = send;
      dns.lookup = lookup;
    },
  };
}

function connectTarget(args: unknown[]): { host: string; port: unknown; path?: string } {
  // `net.connect` passes its already normalised arguments as a single array.
  const [first, second] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (typeof first === "object" && first !== null) {
    const { host, port, path } = first as { host?: string; port?: unknown; path?: string };
    // TLS and HTTP sockets also carry a `path`; only sockets without a port are local pipes.
    if (path && port === undefined) return { host: "", port, path };
    return { host: host ?? "localhost", port };
  }
  if (typeof first === "string" && Number.isNaN(Number(first))) return { host: "", port: undefined, path: first };
  return { host: typeof second === "string" ? second : "localhost", port: first };
}
