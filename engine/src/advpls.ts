import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, statSync } from "node:fs";
import { EventEmitter } from "node:events";
import * as rpc from "vscode-jsonrpc/node";

/** Caminho do binário advpls (TOTVS Language Server). TDSO_ADVPLS sobrescreve. */
export function resolveAdvpls(): string {
  const override = process.env.TDSO_ADVPLS;
  if (override) return override;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const bin: string = require("@totvs/tds-ls");
  if (!existsSync(bin)) throw new Error(`advpls não encontrado em ${bin}`);
  if (process.platform !== "win32" && (statSync(bin).mode & 0o111) === 0) chmodSync(bin, 0o755);
  return bin;
}

export interface Diagnostic {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  severity?: 1 | 2 | 3 | 4;
  code?: string | number;
  source?: string;
  message: string;
}

export interface AdvplsEvents {
  log: [{ type: number; message: string }];
  diagnostics: [{ uri: string; diagnostics: Diagnostic[] }];
  notification: [{ method: string; params: unknown }];
  exit: [{ code: number | null; signal: NodeJS.Signals | null }];
}

/**
 * Um processo advpls em modo `language-server`, falando JSON-RPC por stdio.
 * Não depende do VS Code: é o mesmo protocolo que o TDS-VSCode usa via vscode-languageclient.
 */
export class Advpls extends EventEmitter<AdvplsEvents> {
  private proc?: ChildProcess;
  private conn?: rpc.MessageConnection;
  serverInfo?: { name: string; version?: string };

  get running(): boolean {
    return !!this.conn && !!this.proc && this.proc.exitCode === null;
  }

  async start(options: { settings?: unknown[]; extraArgs?: string[]; rootUri?: string | null } = {}): Promise<void> {
    if (this.running) return;
    const bin = resolveAdvpls();
    const env: NodeJS.ProcessEnv = {};
    for (const k of ["ProgramData", "PATH", "LD_LIBRARY_PATH", "HOME", "USER", "USERPROFILE", "TEMP", "TMP", "TDSO_FAKE"]) {
      if (process.env[k] !== undefined) env[k] = process.env[k];
    }
    // No Linux/macOS o advpls do npm é um script (gzexe) que descompacta o binário em /tmp e o roda como
    // processo filho: matar o script não mata o binário. Grupo de processos próprio para encerrar os dois.
    // TDSO_ADVPLS pode apontar para um simulador em JavaScript (testes).
    const [cmd, args] = /\.[cm]?js$/.test(bin)
      ? [process.execPath, [bin, "language-server", ...(options.extraArgs ?? [])]]
      : [bin, ["language-server", ...(options.extraArgs ?? [])]];
    const proc = spawn(cmd, args, {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    this.proc = proc;
    // stderr do advpls é ruidoso (linter sem workspace etc.); vira log de nível baixo.
    proc.stderr?.on("data", (d: Buffer) => this.emit("log", { type: 4, message: d.toString().trimEnd() }));
    proc.on("exit", (code, signal) => {
      this.conn?.dispose();
      this.conn = undefined;
      this.emit("exit", { code, signal });
    });

    const conn = rpc.createMessageConnection(
      new rpc.StreamMessageReader(proc.stdout!),
      new rpc.StreamMessageWriter(proc.stdin!)
    );
    conn.onNotification("window/logMessage", (p: { type: number; message: string }) => this.emit("log", p));
    conn.onNotification("textDocument/publishDiagnostics", (p: { uri: string; diagnostics: Diagnostic[] }) =>
      this.emit("diagnostics", p)
    );
    conn.onNotification((method: string, params: unknown) => this.emit("notification", { method, params }));
    // Pedidos do servidor ao cliente (registerCapability, workspace/configuration...): resposta neutra.
    conn.onRequest((method: string) => (method === "workspace/configuration" ? [] : null));
    conn.listen();
    this.conn = conn;

    const result: { serverInfo?: { name: string; version?: string } } = await conn.sendRequest("initialize", {
      processId: process.pid,
      clientInfo: { name: "tds-orca" },
      rootUri: options.rootUri ?? null,
      capabilities: {
        textDocument: { publishDiagnostics: { relatedInformation: false } },
        workspace: { configuration: true },
      },
      initializationOptions: { settings: options.settings ?? [] },
    });
    this.serverInfo = result.serverInfo;
    conn.sendNotification("initialized", {});
  }

  /** Envia um pedido ao advpls. `timeoutMs` 0 = sem limite (defrag, aplicação de pacote). */
  async request<T = unknown>(method: string, params?: unknown, timeoutMs = 120_000, signal?: AbortSignal): Promise<T> {
    if (!this.conn) throw new Error("advpls não iniciado");
    const cts = new rpc.CancellationTokenSource();
    const timer = timeoutMs > 0 ? setTimeout(() => cts.cancel(), timeoutMs) : undefined;
    const onAbort = () => cts.cancel();
    signal?.addEventListener("abort", onAbort);
    try {
      return (await this.conn.sendRequest(method, params, cts.token)) as T;
    } catch (e) {
      if (cts.token.isCancellationRequested) {
        throw new Error(signal?.aborted ? `${method}: cancelado` : `${method}: tempo esgotado após ${timeoutMs} ms`);
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      cts.dispose();
    }
  }

  notify(method: string, params?: unknown): void {
    this.conn?.sendNotification(method, params);
  }

  /** Sinaliza o grupo inteiro (script + binário). Síncrono: serve também no `process.on("exit")`. */
  killTree(signal: NodeJS.Signals = "SIGKILL"): void {
    const proc = this.proc;
    if (!proc?.pid) return;
    try {
      if (process.platform === "win32") proc.kill(signal);
      else process.kill(-proc.pid, signal);
    } catch {
      /* grupo já encerrado */
    }
  }

  async stop(): Promise<void> {
    if (!this.proc) return;
    const proc = this.proc;
    try {
      if (this.conn) {
        await this.request("shutdown", undefined, 5_000);
        this.notify("exit");
      }
    } catch {
      /* segue para o kill */
    }
    await new Promise<void>((resolve) => {
      if (proc.exitCode !== null) return resolve();
      const t = setTimeout(resolve, 2_000);
      proc.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
    });
    // O script pode ter saído deixando o binário vivo: o grupo recebe TERM e, se preciso, KILL.
    this.killTree("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    this.killTree("SIGKILL");
    this.proc = undefined;
  }
}
