import { execFile } from "node:child_process";
import { platform } from "node:os";

/** Opens the dashboard in the default browser. Best effort: failures are ignored. */
export function openBrowser(url: string): void {
  const [command, args]: [string, string[]] =
    platform() === "darwin"
      ? ["open", [url]]
      : platform() === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  execFile(command, args, () => {});
}

/** The address to open on this machine for a server that listens on `host`. */
export function dashboardUrl(host: string, port: number): string {
  const local = ["127.0.0.1", "::1", "localhost", "0.0.0.0", "::"].includes(host);
  return `http://${local ? "localhost" : host.includes(":") ? `[${host}]` : host}:${port}`;
}
