import { createConnection, type Socket } from "node:net";
import { spawn } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { EventEmitter } from "node:events";
import { daemonLogFile, daemonSocketPath, tdsoHome } from "./paths";
import type { Caller, EngineEvent } from "./engine";

export class DaemonError extends Error {
  constructor(
    public code: string,
    message: string,
    public data?: Record<string, unknown>
  ) {
    super(message);
  }
}

/** Cliente do daemon (NDJSON). Inicia o daemon sob demanda. */
export class DaemonClient extends EventEmitter<{ event: [EngineEvent]; close: [] }> {
  private sock?: Socket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  static async connect(caller: Caller, opts: { autoStart?: boolean; subscribe?: boolean } = {}): Promise<DaemonClient> {
    const c = new DaemonClient();
    try {
      await c.open();
    } catch (e) {
      if (opts.autoStart === false) throw e;
      startDaemonDetached();
      await waitFor(async () => {
        try {
          await c.open();
          return true;
        } catch {
          return false;
        }
      }, 15_000);
    }
    await c.request("hello", { caller });
    if (opts.subscribe) await c.request("subscribe");
    return c;
  }

  private open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = createConnection(daemonSocketPath());
      s.setEncoding("utf8");
      s.once("connect", () => {
        this.sock = s;
        resolve();
      });
      s.once("error", reject);
      let buf = "";
      s.on("data", (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          if (msg.event) {
            this.emit("event", msg.event);
            continue;
          }
          const p = this.pending.get(msg.id);
          if (!p) continue;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new DaemonError(msg.error.code, msg.error.message, msg.error.data));
          else p.resolve(msg.result);
        }
      });
      s.on("close", () => {
        for (const p of this.pending.values()) p.reject(new DaemonError("unavailable", "Conexão com o daemon encerrada"));
        this.pending.clear();
        this.emit("close");
      });
    });
  }

  request<T = any>(method: string, params?: unknown): Promise<T> {
    if (!this.sock) return Promise.reject(new DaemonError("unavailable", "Sem conexão com o daemon"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.sock!.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  close(): void {
    this.sock?.end();
  }
}

export function startDaemonDetached(): void {
  mkdirSync(tdsoHome(), { recursive: true, mode: 0o700 });
  const log = openSync(daemonLogFile(), "a");
  const child = spawn(process.execPath, [require.resolve("./cli"), "daemon"], {
    detached: true,
    stdio: ["ignore", log, log],
    env: process.env,
    windowsHide: true,
  });
  child.unref();
}

async function waitFor(fn: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new DaemonError("unavailable", `O daemon do tds-orca não subiu em ${timeoutMs / 1000}s (veja ${daemonLogFile()})`);
}
