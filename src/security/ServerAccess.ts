import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Socket } from "socket.io";

export const MIN_TOKEN_LENGTH = 16;

/** The server was configured in a way that would expose it. */
export class ServerAccessError extends Error {}

export interface ServerAccessOptions {
  /**
   * Address to listen on. Default: `127.0.0.1`, reachable from this machine only.
   * Any other address requires a `token`.
   */
  host?: string | undefined;
  /**
   * Shared secret that clients must present, at least 16 characters long.
   * HTTP clients send `Authorization: Bearer <token>`, Socket.IO clients `auth: { token }`.
   */
  token?: string | undefined;
  /**
   * Origins allowed besides the server's own, such as `http://localhost:5173`.
   * `"*"` allows every origin and requires a `token`.
   */
  corsOrigin?: string | string[] | undefined;
}

export type AccessDecision =
  | { allowed: true; crossOrigin?: string }
  | { allowed: false; reason: string };

/**
 * Decides who may talk to a WorldSim server (ADR 016).
 *
 * Without a token only this machine is served, under a local host name, so that neither another
 * computer nor a web page open in the user's browser can reach the server. With a token, holding
 * it is what grants access. Foreign origins are refused in both cases.
 */
export class ServerAccess {
  readonly host: string;
  private readonly tokenDigest: Buffer | null;
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly anyOrigin: boolean;

  constructor(serverName: string, options: ServerAccessOptions = {}) {
    this.host = options.host ?? "127.0.0.1";

    if (options.token !== undefined && options.token.length < MIN_TOKEN_LENGTH) {
      throw new ServerAccessError(`[${serverName}] token must be at least ${MIN_TOKEN_LENGTH} characters long.`);
    }
    this.tokenDigest = options.token === undefined ? null : digest(options.token);

    const origins = [options.corsOrigin ?? []].flat();
    this.anyOrigin = origins.includes("*");
    this.allowedOrigins = new Set(
      origins.filter((origin) => origin !== "*").map((origin) => {
        const parsed = parseUrl(origin);
        if (!parsed || parsed.origin === "null") {
          throw new ServerAccessError(`[${serverName}] corsOrigin "${origin}" is not an origin such as "http://localhost:5173".`);
        }
        return parsed.origin;
      }),
    );

    if (!this.requiresToken) {
      if (!isLoopback(this.host)) {
        throw new ServerAccessError(
          `[${serverName}] host "${this.host}" can be reached from other machines: set a token, or listen on 127.0.0.1.`,
        );
      }
      if (this.anyOrigin) {
        throw new ServerAccessError(
          `[${serverName}] corsOrigin "*" lets every web page control this server: set a token, or list the allowed origins.`,
        );
      }
    }
  }

  get requiresToken(): boolean {
    return this.tokenDigest !== null;
  }

  /** Checks where a request comes from. The token is checked separately, by {@link hasToken}. */
  checkSource(req: IncomingMessage): AccessDecision {
    const host = parseHost(req.headers.host);
    if (!host) return { allowed: false, reason: "Invalid Host header" };

    if (!this.requiresToken) {
      // The bind address does not cover an HTTP server supplied by the application, nor a proxy.
      const proxied = req.headers.forwarded !== undefined || req.headers["x-forwarded-for"] !== undefined;
      if (proxied || !isLoopback(req.socket.remoteAddress ?? "")) {
        return { allowed: false, reason: "Remote access requires a token" };
      }
      // DNS rebinding: a foreign name that resolves to this machine.
      if (!isLoopback(host.hostname)) {
        return { allowed: false, reason: "Unexpected Host header" };
      }
    }

    const { origin } = req.headers;
    if (origin === undefined) return { allowed: true };
    const parsed = parseUrl(origin);
    if (!parsed || parsed.origin === "null") return { allowed: false, reason: "Origin not allowed" };
    if (parsed.host === host.host) return { allowed: true };
    if (this.anyOrigin || this.allowedOrigins.has(parsed.origin)) {
      return { allowed: true, crossOrigin: parsed.origin };
    }
    return { allowed: false, reason: "Origin not allowed" };
  }

  /** True when no token is configured or the request carries the right one. */
  hasToken(req: IncomingMessage): boolean {
    return this.matches(bearerToken(req));
  }

  /** Options for the Socket.IO server. `custom` cannot switch the checks off. */
  socketOptions(custom: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
    const next = custom.allowRequest as AllowRequest | undefined;
    const allowRequest: AllowRequest = (req, done) => {
      const decision = this.checkSource(req);
      if (!decision.allowed) done(decision.reason, false);
      else if (next) next(req, done);
      else done(null, true);
    };
    return {
      ...custom,
      cors: {
        methods: ["GET", "POST"],
        ...(custom.cors as object | undefined),
        origin: this.anyOrigin ? true : [...this.allowedOrigins],
      },
      allowRequest,
    };
  }

  /** Socket.IO middleware that refuses clients without the token. */
  readonly socketMiddleware = (socket: Pick<Socket, "handshake" | "request">, next: (err?: Error) => void): void => {
    const auth = socket.handshake.auth as Record<string, unknown> | undefined;
    const presented = typeof auth?.token === "string" ? auth.token : bearerToken(socket.request);
    next(this.matches(presented) ? undefined : new Error("Unauthorized"));
  };

  private matches(presented: string | undefined): boolean {
    if (this.tokenDigest === null) return true;
    // Comparing digests keeps the time independent of the token's length and content.
    return presented !== undefined && timingSafeEqual(digest(presented), this.tokenDigest);
  }
}

type AllowRequest = (
  req: IncomingMessage,
  done: (err: string | null | undefined, success: boolean) => void,
) => void;

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function bearerToken(req: IncomingMessage): string | undefined {
  return /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function parseHost(header: string | undefined): URL | null {
  if (!header || /[\s/?#@\\]/.test(header)) return null;
  return parseUrl(`http://${header}`);
}

function isLoopback(address: string): boolean {
  const name = address.replace(/^\[|\]$/g, "").replace(/^::ffff:(?=\d)/i, "").toLowerCase();
  return name === "localhost" || name === "::1" || /^127(\.\d{1,3}){3}$/.test(name);
}
