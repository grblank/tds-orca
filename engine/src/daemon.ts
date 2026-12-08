import { createServer, createConnection, type Socket } from "node:net";
import { chmodSync, existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { daemonSocketPath, tdsoHome } from "./paths";
import { Engine, OpError, type Caller, type EngineEvent } from "./engine";

/**
 * Protocolo do daemon: JSON por linha (NDJSON) num socket Unix (pipe nomeado no Windows).
 *   cliente → {"id":1,"method":"compile","params":{...}}
 *   daemon  → {"id":1,"result":...} | {"id":1,"error":{"code","message"}} | {"event":{...}}
 * Métodos do próprio protocolo: hello {caller: {kind, name, cwd}} (pode ser repetido para trocar a pasta),
 * subscribe, cancel, daemon.stop.
 * Sem dependências do lado do cliente: o worker do plugin ORCA fala isso com node:net puro.
 */
export const PROTOCOL_VERSION = 1;

interface ClientState {
  caller: Caller;
  subscribed: boolean;
  aborts: Map<number, AbortController>;
}

export async function runDaemon(options: { idleMinutes?: number } = {}): Promise<void> {
  const home = tdsoHome();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const sock = daemonSocketPath();
  if (process.platform !== "win32" && existsSync(sock)) {
    const alive = await new Promise<boolean>((res) => {
      const c = createConnection(sock, () => {
        c.destroy();
        res(true);
      });
      c.on("error", () => res(false));
    });
    if (alive) throw new Error(`Já existe um daemon do tds-orca em ${sock}`);
    unlinkSync(sock);
  }

  const engine = new Engine();
  await engine.start();
  const clients = new Set<Socket>();
  const state = new WeakMap<Socket, ClientState>();
  const idleMs = (options.idleMinutes ?? 30) * 60_000;
  let idleTimer: NodeJS.Timeout | undefined;

  const send = (s: Socket, msg: unknown) => {
    if (!s.destroyed) s.write(JSON.stringify(msg) + "\n");
  };
  const broadcast = (event: EngineEvent) => {
    for (const s of clients) if (state.get(s)?.subscribed) send(s, { event });
  };
  engine.on("event", broadcast);

  const shutdown = async (code = 0) => {
    for (const s of clients) s.destroy();
    server.close();
    await engine.stop();
    if (process.platform !== "win32" && existsSync(sock)) unlinkSync(sock);
    process.exit(code);
  };

  // Sem clientes e sem sessão por `idleMinutes`: encerra. Com sessão aberta, segue vivo.
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (clients.size === 0 && !engine.sessionInfo()) idleTimer = setTimeout(() => void shutdown(0), idleMs);
  };

  const server = createServer((s) => {
    clients.add(s);
    state.set(s, { caller: { kind: "cli" }, subscribed: false, aborts: new Map() });
    armIdle();
    let buf = "";
    s.setEncoding("utf8");
    s.on("data", (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) void handle(s, line);
      }
    });
    s.on("close", () => {
      state.get(s)?.aborts.forEach((a) => a.abort());
      clients.delete(s);
      armIdle();
    });
    s.on("error", () => undefined);
  });

  async function handle(s: Socket, line: string): Promise<void> {
    let msg: { id?: number; method?: string; params?: any };
    try {
      msg = JSON.parse(line);
    } catch {
      return send(s, { id: null, error: { code: "invalid_request", message: "JSON inválido" } });
    }
    const st = state.get(s)!;
    const { id, method, params } = msg;
    try {
      switch (method) {
        case "hello": {
          const kind = params?.caller?.kind;
          const cwd = typeof params?.caller?.cwd === "string" && params.caller.cwd ? params.caller.cwd : undefined;
          // Quem já se apresentou como agente não vira pessoa num segundo hello.
          const next = st.caller.kind === "agent" ? "agent" : kind === "human" || kind === "agent" ? kind : "cli";
          st.caller = { kind: next, name: params?.caller?.name ?? st.caller.name, cwd };
          return send(s, { id, result: { protocol: PROTOCOL_VERSION, pid: process.pid, methods: engine.methods() } });
        }
        case "subscribe":
          st.subscribed = true;
          send(s, { id, result: { ok: true } });
          return send(s, { event: { type: "session", session: engine.sessionInfo() } });
        case "cancel":
          st.aborts.get(params?.id)?.abort();
          return send(s, { id, result: { ok: true } });
        case "daemon.stop":
          if (st.caller.kind === "agent") throw new OpError("denied", "Agentes não param o daemon.");
          send(s, { id, result: { ok: true } });
          return void setTimeout(() => void shutdown(0), 50);
        default: {
          const ac = new AbortController();
          if (typeof id === "number") st.aborts.set(id, ac);
          try {
            const result = await engine.call(String(method), params ?? {}, st.caller, ac.signal);
            send(s, { id, result: result ?? null });
          } finally {
            if (typeof id === "number") st.aborts.delete(id);
            armIdle();
          }
        }
      }
    } catch (e) {
      const code = e instanceof OpError ? e.code : "failed";
      const data = e instanceof OpError ? e.data : undefined;
      send(s, { id, error: { code, message: (e as Error).message, ...(data ? { data } : {}) } });
    }
  }

  // Último recurso: se o daemon sair por qualquer caminho, o advpls não fica órfão.
  process.on("exit", () => engine.ls.killTree("SIGKILL"));

  try {
    await new Promise<void>((res, rej) => {
      server.once("error", rej);
      server.listen(sock, () => res());
    });
  } catch (e) {
    await engine.stop();
    throw e;
  }
  if (process.platform !== "win32") chmodSync(sock, 0o600);
  writeFileSync(join(home, "daemon.pid"), String(process.pid));
  armIdle();
  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));
  console.log(`tds-orca daemon ouvindo em ${sock} (advpls ${engine.ls.serverInfo?.version ?? "?"})`);
}
