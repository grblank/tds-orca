import { EventEmitter } from "node:events";
import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { readAppserverIni } from "./appserver-ini";
import { Advpls, type Diagnostic } from "./advpls";
import { fromFileUri, ownServersFile, sessionsFile, tdsServersFile, toFileUri } from "./paths";
import {
  AUTHORIZATION_TOKEN_EXPIRED,
  ConnType,
  parseInspectorFunctions,
  parseInspectorObjects,
  req,
  type Ctx,
  type MonitorTarget,
  type Req,
  type ServerType,
} from "./protocol";
import {
  accessAllows,
  normalizeType,
  rank,
  ServerStore,
  suggestIncludes,
  TIER_LABEL,
  TIERS,
  type AgentAccess,
  type Inventory,
  type ServerConfig,
  type Tier,
} from "./servers";

/** Quem pediu. A política de acesso vale para `agent`; `human` é o painel do ORCA; `cli` é o terminal. */
export interface Caller {
  kind: "human" | "agent" | "cli";
  name?: string;
  /** Pasta de trabalho de quem chamou: é onde se procura o tds-orca.yaml do projeto. */
  cwd?: string;
}

export interface Activity {
  at: number;
  caller: Caller;
  op: string;
  ok: boolean;
  summary: string;
  ms: number;
}

export interface SessionInfo {
  serverId: string;
  serverName: string;
  address: string;
  port: number;
  environment: string;
  user: string;
  build: string;
  connectedAt: number;
  tier: Tier | null;
  agentAccess: AgentAccess;
  /** Servidor marcado "só monitorar": compilar, aplicar pacote e alterar o RPO são recusados (para todos). */
  monitorOnly: boolean;
  /** Como entrou: senha digitada, login salvo (token de reconexão) ou servidor sem autenticação. */
  via: "password" | "saved-login" | "no-auth";
}

export type EngineEvent =
  | { type: "session"; session: SessionInfo | null }
  | { type: "inventory" }
  | { type: "activity"; activity: Activity }
  | { type: "busy"; op: string | null }
  | { type: "log"; level: number; message: string };

export type OpErrorCode = "invalid_params" | "not_connected" | "denied" | "busy" | "failed" | "needs_password";
export class OpError extends Error {
  constructor(
    public code: OpErrorCode,
    message: string,
    public data?: Record<string, unknown>
  ) {
    super(message);
  }
}

export const ADVPL_SOURCE_EXT = new Set([
  ".prw", ".prx", ".prg", ".ppx", ".ppp", ".tlpp", ".apw", ".aph", ".ahu", ".apl", ".4gl", ".per",
]);

interface Session extends SessionInfo {
  server: ServerConfig;
  token: string;
  authorizationToken: string;
  cwd?: string;
}

/**
 * Quem pode chamar cada operação:
 *  - none/read/compile/admin: pessoas sempre; agentes conforme o acesso do ambiente conectado.
 *  - config: cadastro que nunca aumenta o que agentes podem fazer (servidor novo, ambiente novo, includes,
 *    marcar como produção). Agentes podem, e fica no registro de atividade.
 *  - human: só pessoas (conectar, afrouxar tipo de ambiente, política de agentes, aceitar o tds-orca.yaml).
 */
type Need = AgentAccess | "config" | "human";
interface OpDef {
  need: Need;
  /** Altera o servidor (o que dizer na recusa): não roda em servidor "só monitorar", nem para pessoas. */
  changesServer?: string;
  /** Operação que altera o servidor: roda uma por vez (como o bloqueio de build do TDS). */
  exclusive?: boolean;
  run(p: Record<string, any>, caller: Caller, signal?: AbortSignal): Promise<unknown>;
}

export interface CompileFileResult {
  file: string;
  status: string;
  message: string;
  detail?: string;
}
export interface CompileDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  code?: string | number;
}
export interface CompileOutcome {
  ok: boolean;
  returnCode?: number;
  files: CompileFileResult[];
  diagnostics: CompileDiagnostic[];
  errors: number;
  warnings: number;
}

const SEVERITY = { 1: "error", 2: "warning", 3: "info", 4: "hint" } as const;

export class Engine extends EventEmitter<{ event: [EngineEvent] }> {
  readonly ls = new Advpls();
  readonly store = new ServerStore();
  private session?: Session;
  /**
   * Conexão de monitor (connType 13), como a do TDS-VSCode: `reconnect` com o token da sessão, com o nome
   * "<servidor>_monitor". As operações do monitor só funcionam com ela; com o token da sessão de compilação o
   * AppServer devolve a lista vazia e o status "bloqueado".
   */
  private monitorConn?: { token: string; name: string; session: Session };
  private readonly activityLog: Activity[] = [];
  private lock: Promise<unknown> = Promise.resolve();
  private busyOp: string | null = null;

  constructor() {
    super();
    this.ls.on("log", (l) => this.emit("event", { type: "log", level: l.type, message: l.message }));
    this.ls.on("exit", () => {
      this.monitorConn = undefined;
      if (this.session) {
        this.session = undefined;
        this.emit("event", { type: "session", session: null });
      }
    });
  }

  async start(): Promise<void> {
    await this.ls.start();
  }

  async stop(): Promise<void> {
    if (this.session) {
      await this.raw(req.disconnect(this.session.token, this.session.serverName), 10_000).catch(() => undefined);
    }
    await this.ls.stop();
  }

  sessionInfo(): SessionInfo | null {
    if (!this.session) return null;
    const { server: _s, token: _t, authorizationToken: _a, cwd: _c, ...info } = this.session;
    return info;
  }

  activity(limit = 50): Activity[] {
    return this.activityLog.slice(-limit);
  }

  methods(): string[] {
    return Object.keys(this.ops);
  }

  /** Ponto de entrada único: aplica política, serializa operações exclusivas e registra atividade. */
  async call(method: string, params: Record<string, any> = {}, caller: Caller, signal?: AbortSignal): Promise<unknown> {
    const op = this.ops[method];
    if (!op) throw new OpError("invalid_params", `Operação desconhecida: ${method}`);
    try {
      this.authorize(method, op.need, caller);
      if (op.changesServer && this.session?.monitorOnly) {
        throw new OpError(
          "denied",
          `${this.session.serverName} está marcado como "só monitorar": ${op.changesServer} não roda nele. ` +
            `Conecte-se a um ambiente de desenvolvimento ou homologação para isso.`
        );
      }
    } catch (e) {
      // Recusas sempre entram no log: é o que a pessoa precisa ver quando um agente tenta algo.
      this.record(caller, method, false, (e as Error).message, Date.now());
      throw e;
    }
    // Consultas triviais (status, listas) não poluem o log; leituras de agentes e mudanças de cadastro entram.
    const logIt = op.need !== "none" && (op.need !== "read" || caller.kind === "agent");

    const exec = async () => {
      const t0 = Date.now();
      if (op.exclusive) this.setBusy(method);
      try {
        const result = await op.run(params, caller, signal);
        if (logIt) this.record(caller, method, true, summarize(method, params, result), t0);
        return result;
      } catch (e) {
        if (op.need !== "none") this.record(caller, method, false, (e as Error).message, t0);
        throw e;
      } finally {
        if (op.exclusive) this.setBusy(null);
      }
    };

    if (!op.exclusive) return exec();
    // Operações exclusivas entram em fila: o advpls não aceita dois builds/pacotes ao mesmo tempo.
    const run = this.lock.then(exec, exec);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private authorize(method: string, need: Need, caller: Caller): void {
    if (need === "human") {
      if (caller.kind === "agent") {
        throw new OpError("denied", `${method} é feito por uma pessoa (painel do ORCA ou terminal), não por um agente.`);
      }
      return;
    }
    if (caller.kind !== "agent" || need === "none" || need === "config") return;
    if (!this.session) return; // a falta de conexão é tratada pela própria operação
    const have = this.session.agentAccess;
    if (!accessAllows(have, need)) {
      throw new OpError(
        "denied",
        `Agentes têm acesso "${have}" em ${this.session.serverName}/${this.session.environment}; ${method} exige "${need}". ` +
          `Peça a uma pessoa para executar, ou para liberar com: tdso policy set "${this.session.serverName}" ${need} --env ${this.session.environment}`
      );
    }
  }

  private setBusy(op: string | null): void {
    this.busyOp = op;
    this.emit("event", { type: "busy", op });
  }

  private record(caller: Caller, op: string, ok: boolean, summary: string, t0: number): void {
    const a: Activity = { at: Date.now(), caller, op, ok, summary, ms: Date.now() - t0 };
    this.activityLog.push(a);
    if (this.activityLog.length > 500) this.activityLog.shift();
    this.emit("event", { type: "activity", activity: a });
  }

  private raw<T>(r: Req, timeoutMs?: number, signal?: AbortSignal): Promise<T> {
    return this.ls.request<T>(r.method, r.params, timeoutMs, signal);
  }

  private ctx(): Ctx {
    if (!this.session) {
      throw new OpError("not_connected", "Nenhum servidor conectado. Conecte pelo painel TDS do ORCA ou com `tdso connect`.");
    }
    return { token: this.session.token, environment: this.session.environment, authorizationToken: this.session.authorizationToken };
  }

  /** Abre (uma vez por sessão) a conexão de monitor e devolve o contexto com o token dela. */
  private async monitorCtx(): Promise<Ctx> {
    const base = this.ctx();
    const s = this.session!;
    if (this.monitorConn?.session === s) return { ...base, token: this.monitorConn.token };
    await this.closeMonitor();
    const name = `${s.serverName}_monitor`;
    const r = await this.raw<{ connectionToken?: string }>(req.reconnect(s.token, name, ConnType.MONITOR), 60_000).catch((e: Error) => {
      throw new OpError("failed", `Não abriu a conexão de monitor em ${s.serverName}: ${e.message}`);
    });
    if (!r?.connectionToken) {
      throw new OpError("failed", `${s.serverName} recusou a conexão de monitor${s.user ? ` (usuário ${s.user})` : ""}. O usuário tem acesso ao monitor?`);
    }
    this.monitorConn = { token: r.connectionToken, name, session: s };
    return { ...base, token: r.connectionToken };
  }

  private async closeMonitor(): Promise<void> {
    const m = this.monitorConn;
    this.monitorConn = undefined;
    if (m) await this.raw(req.disconnect(m.token, m.name), 10_000).catch(() => undefined);
  }

  /** Pedido do monitor. Se a conexão de monitor tiver caído (o AppServer reiniciou, por exemplo), reabre uma vez. */
  private async monitor<T>(make: (c: Ctx) => Req, timeoutMs = 60_000): Promise<T> {
    try {
      return await this.raw<T>(make(await this.monitorCtx()), timeoutMs);
    } catch (e) {
      if (e instanceof OpError) throw e;
      await this.closeMonitor();
      return this.raw<T>(make(await this.monitorCtx()), timeoutMs);
    }
  }

  private server(idOrName: unknown, cwd?: string): ServerConfig {
    if (typeof idOrName !== "string" || !idOrName) throw new OpError("invalid_params", "Informe o servidor (id ou nome).");
    const s = this.store.find(idOrName, cwd);
    if (!s) {
      const names = this.store.list(cwd).map((x) => x.name);
      throw new OpError("invalid_params", `Servidor não encontrado: ${idOrName}. Cadastrados: ${names.join(", ") || "nenhum"}.`);
    }
    return s;
  }

  /** Depois de mudar cadastro, tipo ou política: recalcula o acesso da sessão aberta e avisa os painéis. */
  private changed(): void {
    const s = this.session;
    if (s) {
      const server = this.store.find(s.serverId, s.cwd);
      if (server) {
        const env = this.store.environmentView(server, s.environment, s.cwd);
        s.server = server;
        s.serverName = server.name;
        s.tier = env.tier;
        s.agentAccess = env.agentAccess;
        s.monitorOnly = this.isMonitorOnly(server.id, s.cwd);
      }
      this.emit("event", { type: "session", session: this.sessionInfo() });
    }
    this.emit("event", { type: "inventory" });
  }

  private isMonitorOnly(serverId: string, cwd?: string): boolean {
    return !!this.store.inventory(cwd).servers.find((x) => x.id === serverId)?.monitorOnly;
  }

  /** Marca/desmarca "só monitorar". Desmarcar dá mais poder (a qualquer um): só uma pessoa. */
  private setMonitorOnly(server: ServerConfig, on: boolean, c: Caller): void {
    if (!on && c.kind === "agent") {
      throw new OpError("denied", `Só uma pessoa desmarca "só monitorar" em ${server.name}: isso libera compilar e aplicar pacotes nele.`);
    }
    try {
      this.store.setMonitorOnly(server.id, on, c.cwd);
    } catch (e) {
      throw new OpError("invalid_params", (e as Error).message);
    }
  }

  private async validate(address: string, port: number, type: ServerConfig["type"]): Promise<{ build: string; secure: boolean }> {
    const r = await this.raw<{ build: string; secure: number }>(req.validation(address, port, type), 60_000).catch(() => undefined);
    if (!r?.build) {
      throw new OpError("failed", `${address}:${port} não respondeu. Confira endereço, porta e se o AppServer está no ar.`);
    }
    return { build: r.build, secure: !!r.secure };
  }

  private includesFor(server: ServerConfig): string[] {
    return server.includes.length ? server.includes : this.store.globalIncludes();
  }

  // ------------------------------------------------------------------ operações

  private readonly ops: Record<string, OpDef> = {
    status: {
      need: "none",
      run: async () => ({
        advpls: this.ls.serverInfo ?? null,
        session: this.sessionInfo(),
        busy: this.busyOp,
      }),
    },

    inventory: { need: "none", run: async (_p, c) => this.store.inventory(c.cwd) },

    /** Compatibilidade: mesma lista do inventário. */
    "servers.list": { need: "none", run: async (_p, c) => this.store.inventory(c.cwd).servers },

    doctor: { need: "none", run: async (p, c) => this.doctor(c.cwd, !!p.probe) },

    /** Lê um appserver.ini (ambientes e porta) sem cadastrar nada: serve ao formulário de servidor novo. */
    "ini.read": {
      need: "none",
      run: async (p, c) => {
        if (!p.file) throw new OpError("invalid_params", "Informe o caminho do appserver.ini.");
        const file = resolve(c.cwd ?? process.cwd(), String(p.file));
        if (!existsSync(file)) throw new OpError("invalid_params", `Arquivo não encontrado: ${file}`);
        return readAppserverIni(file);
      },
    },

    /** Pastas de include prováveis (as de outros servidores e as do repositório com .ch). */
    "servers.suggestIncludes": { need: "none", run: async (_p, c) => suggestIncludes(this.store.inventory(c.cwd)) },

    "servers.validate": {
      need: "read",
      run: async (p) => {
        if (!p.address || !p.port) throw new OpError("invalid_params", "Informe address e port.");
        return this.validate(String(p.address), Number(p.port), normalizeType(p.type));
      },
    },

    /** Mesmos campos do "New Server" do TDS-VSCode: tipo, nome, endereço, grupo, porta, includes. */
    "servers.add": {
      need: "config",
      run: async (p, c) => {
        if (!p.name || !p.address || !p.port) throw new OpError("invalid_params", "Informe nome, endereço e porta.");
        const type = normalizeType(p.type);
        let build: string = p.buildVersion ?? "";
        let secure = !!p.secure;
        if (!build) ({ build, secure } = await this.validate(String(p.address), Number(p.port), type));
        const added = this.store.add(
          {
            name: String(p.name).trim(),
            group: typeof p.group === "string" && p.group.trim() ? p.group.trim() : undefined,
            type,
            address: String(p.address).trim(),
            port: Number(p.port),
            buildVersion: build,
            secure,
            includes: asList(p.includes),
            environments: asList(p.environments),
          },
          c.cwd
        );
        if (p.monitorOnly === true) this.setMonitorOnly(added, true, c);
        this.changed();
        return this.store.find(added.id, c.cwd) ?? added;
      },
    },

    "servers.update": {
      need: "config",
      run: async (p, c) => {
        const s = this.server(p.server, c.cwd);
        const fields: Record<string, unknown> = {};
        if (p.name !== undefined) fields.name = String(p.name).trim();
        if (p.group !== undefined) fields.group = String(p.group).trim();
        if (p.includes !== undefined) fields.includes = asList(p.includes);
        if (p.address !== undefined) fields.address = String(p.address).trim();
        if (p.port !== undefined) fields.port = Number(p.port);
        if (Object.keys(fields).length) this.store.update(s.id, fields, c.cwd);
        if (typeof p.monitorOnly === "boolean" && p.monitorOnly !== !!s.monitorOnly) this.setMonitorOnly(s, p.monitorOnly, c);
        this.changed();
        return this.store.find(s.id, c.cwd);
      },
    },

    /** "Só monitorar": produção que não se compila daqui. Marcar é cadastro; desmarcar, só uma pessoa. */
    "servers.setMonitorOnly": {
      need: "config",
      run: async (p, c) => {
        const s = this.server(p.server, c.cwd);
        const on = p.on !== false;
        this.setMonitorOnly(s, on, c);
        this.changed();
        return { server: s.name, monitorOnly: this.isMonitorOnly(s.id, c.cwd) };
      },
    },

    "servers.remove": {
      need: "human",
      run: async (p, c) => {
        const s = this.server(p.server, c.cwd);
        if (this.session?.serverId === s.id) throw new OpError("busy", `Desconecte de ${s.name} antes de remover.`);
        const how = this.store.remove(s.id);
        this.changed();
        return { server: s.name, result: how };
      },
    },

    "servers.link": {
      need: "config",
      run: async (p, c) => {
        const a = this.server(p.server, c.cwd);
        const b = this.server(p.sameAs, c.cwd);
        this.store.link(a.id, b.id);
        this.changed();
        return { server: a.name, sameAs: b.name };
      },
    },

    "servers.unlink": {
      need: "human",
      run: async (p, c) => {
        const a = this.server(p.server, c.cwd);
        this.store.unlink(a.id);
        this.changed();
        return { server: a.name };
      },
    },

    /** "Não é o mesmo servidor": some com o aviso de duplicado para este par. */
    "servers.notSame": {
      need: "human",
      run: async (p, c) => {
        const a = this.server(p.server, c.cwd);
        const b = this.server(p.other, c.cwd);
        this.store.markNotSame(a.id, b.id);
        this.changed();
        return { ok: true };
      },
    },

    "environment.add": {
      need: "config",
      run: async (p, c) => {
        const s = this.server(p.server, c.cwd);
        const names = asList(p.environments ?? p.environment);
        if (!names.length) throw new OpError("invalid_params", "Informe o nome do ambiente (como no appserver.ini).");
        for (const e of names) this.store.addEnvironment(s.id, e);
        this.changed();
        return { server: s.name, environments: names };
      },
    },

    "environment.remove": {
      need: "human",
      run: async (p, c) => {
        const s = this.server(p.server, c.cwd);
        if (!p.environment) throw new OpError("invalid_params", "Informe o ambiente.");
        this.store.removeEnvironment(s.id, String(p.environment));
        this.changed();
        return { server: s.name, environment: p.environment };
      },
    },

    /** Lê os ambientes do appserver.ini e cadastra os que faltam (dryRun só mostra). */
    "environment.importIni": {
      need: "config",
      run: async (p, c) => {
        const s = this.server(p.server, c.cwd);
        if (!p.file) throw new OpError("invalid_params", "Informe o caminho do appserver.ini.");
        const file = resolve(c.cwd ?? process.cwd(), String(p.file));
        if (!existsSync(file)) throw new OpError("invalid_params", `Arquivo não encontrado: ${file}`);
        const ini = readAppserverIni(file);
        const added = ini.environments.map((e) => e.name).filter((e) => !s.environments.includes(e));
        if (!p.dryRun) {
          for (const e of added) this.store.addEnvironment(s.id, e);
          if (added.length) this.changed();
        }
        return {
          server: s.name,
          environments: ini.environments,
          added: p.dryRun ? [] : added,
          wouldAdd: p.dryRun ? added : [],
          tcpPort: ini.tcpPort,
          portMatches: ini.tcpPort === undefined ? null : ini.tcpPort === s.port,
          services: ini.services,
        };
      },
    },

    /** Um ou vários: {server, environment, tier} ou {items: [...]}. tier null volta a "sem tipo". */
    "environment.setTier": {
      need: "config",
      run: async (p, c) => {
        const items: { server: string; environment: string; tier: Tier | null }[] = Array.isArray(p.items)
          ? p.items
          : [{ server: p.server, environment: p.environment, tier: p.tier }];
        const inv = this.store.inventory(c.cwd);
        const done = [];
        for (const it of items) {
          const s = this.server(it.server, c.cwd);
          if (!it.environment) throw new OpError("invalid_params", "Informe o ambiente.");
          const tier = it.tier ?? null;
          if (tier !== null && !TIERS.includes(tier)) {
            throw new OpError("invalid_params", "Tipo deve ser production, homolog ou development.");
          }
          const before = inv.servers.find((x) => x.id === s.id)?.environments.find((e) => e.name === it.environment);
          // Agentes só apertam: marcar como produção pode; afrouxar é com uma pessoa.
          if (c.kind === "agent" && (tier === null || rank(tier) > rank(before?.tier ?? null))) {
            throw new OpError(
              "denied",
              `Só uma pessoa muda ${s.name}/${it.environment} para ${tier ? TIER_LABEL[tier] : "sem tipo"}: isso daria mais acesso a agentes. ` +
                `Peça para clicar no tipo no painel TDS do ORCA ou rodar: tdso env tier "${s.name}" ${it.environment} ${tier ?? "none"}`
            );
          }
          this.store.setTier(s.id, it.environment, tier);
          done.push({ server: s.name, environment: it.environment, tier });
        }
        this.changed();
        const after = this.store.inventory(c.cwd);
        return done.map((d) => {
          const v = after.servers.find((x) => x.name === d.server)?.environments.find((e) => e.name === d.environment);
          return { ...d, effective: v?.tier ?? null, source: v?.tierSource ?? null, agentAccess: v?.agentAccess };
        });
      },
    },

    "warnings.dismiss": {
      need: "human",
      run: async (p) => {
        if (!p.id) throw new OpError("invalid_params", "Informe o id do aviso.");
        this.store.dismiss(String(p.id));
        this.changed();
        return { ok: true };
      },
    },

    /** Grava o tds-orca.yaml na raiz do repositório para a equipe (sem usuários, senhas ou tokens). */
    "project.share": {
      need: "config",
      run: async (p, c) => {
        if (!c.cwd) throw new OpError("invalid_params", "Abra a pasta do repositório de fontes para compartilhar.");
        try {
          const r = this.store.exportProject(c.cwd, p.servers ? asList(p.servers).map((x) => this.server(x, c.cwd).id) : undefined, c.kind !== "agent");
          this.changed();
          return r;
        } catch (e) {
          throw new OpError("invalid_params", (e as Error).message);
        }
      },
    },

    /** Aceita os tipos do tds-orca.yaml que liberam mais para agentes. */
    "project.accept": {
      need: "human",
      run: async (_p, c) => {
        const n = this.store.acceptProject(c.cwd);
        this.changed();
        return { accepted: n };
      },
    },

    "policy.set": {
      need: "human",
      run: async (p, c) => {
        const s = this.server(p.server, c.cwd);
        if (!["none", "read", "compile", "admin"].includes(p.access)) {
          throw new OpError("invalid_params", "access deve ser none, read, compile ou admin.");
        }
        this.store.setAgentAccess(s.id, p.access, p.environment);
        this.changed();
        return { server: s.name, environment: p.environment ?? "*", access: p.access };
      },
    },

    /**
     * Conecta como o TDS-VSCode: primeiro tenta o login salvo (token de reconexão do tds-orca ou do próprio
     * TDS-VSCode), sem senha. Se não houver ou não valer, responde needs_password e o painel pede a senha.
     */
    "session.connect": {
      need: "human",
      exclusive: true,
      run: async (p, c) => {
        const s = this.server(p.server, c.cwd);
        const environment: string =
          p.environment || s.lastEnvironment || (s.environments.length === 1 ? s.environments[0] : "");
        if (!environment) {
          throw new OpError("invalid_params", `Informe o ambiente de ${s.name}. Conhecidos: ${s.environments.join(", ") || "nenhum"}.`);
        }
        if (this.session) {
          await this.closeMonitor();
          await this.raw(req.disconnect(this.session.token, this.session.serverName), 10_000).catch(() => undefined);
          this.session = undefined;
          this.emit("event", { type: "session", session: null });
        }
        const view = this.store.environmentView(s, environment, c.cwd);
        let user: string = p.user ?? view.lastUser ?? s.lastUser ?? "";
        let token = "";
        let via: SessionInfo["via"] = "password";

        if (p.password === undefined) {
          for (const saved of this.store.savedTokens(s.id, environment)) {
            const r = await this.raw<{ connectionToken?: string; user?: string }>(req.reconnect(saved.token, s.name), 60_000).catch(
              () => undefined
            );
            if (r?.connectionToken) {
              token = r.connectionToken;
              user = r.user || user;
              via = "saved-login";
              break;
            }
          }
        }

        let build = s.buildVersion;
        if (!token) {
          if (!build) build = (await this.validate(s.address, s.port, s.type)).build;
          const conn = await this.raw<{ connectionToken?: string; needAuthentication?: boolean }>(
            req.connect({ serverName: s.name, id: s.id, type: s.type, address: s.address, port: s.port, build, secure: s.secure, environment }),
            60_000
          ).catch(() => undefined);
          if (!conn?.connectionToken) {
            throw new OpError("failed", `Não foi possível conectar em ${s.name} (${s.address}:${s.port}). O AppServer está no ar?`);
          }
          token = conn.connectionToken;
          if (conn.needAuthentication === false) {
            via = "no-auth";
          } else {
            if (p.password === undefined) {
              await this.raw(req.disconnect(token, s.name), 10_000).catch(() => undefined);
              throw new OpError("needs_password", `Senha de ${user || "usuário"} em ${s.name}/${environment}.`, {
                server: s.id,
                environment,
                user,
              });
            }
            const a = await this.raw<{ connectionToken?: string }>(
              req.authentication(token, environment, user, String(p.password), p.encoding ?? "CP1252"),
              60_000
            ).catch(() => undefined);
            if (!a?.connectionToken) {
              throw new OpError("needs_password", `Usuário ou senha recusados em ${s.name}/${environment}.`, {
                server: s.id,
                environment,
                user,
                rejected: true,
              });
            }
            token = a.connectionToken;
          }
        }

        let authorizationToken = "";
        if (p.rpoToken) {
          const r = await this.raw<{ sucess: boolean; message: string }>(req.rpoToken({ token, environment }, p.rpoToken), 30_000).catch(
            (e: Error) => ({ sucess: false, message: e.message })
          );
          if (!r.sucess) throw new OpError("failed", `RPO token recusado: ${r.message}`);
          authorizationToken = p.rpoToken;
        }

        // Como o TDS-VSCode: guarda o token (renovado) para a próxima vez entrar sem senha.
        if (via !== "no-auth" && p.remember !== false) this.store.saveSession(s.id, environment, token, user);
        if (!s.environments.includes(environment)) this.store.addEnvironment(s.id, environment);
        const env = this.store.environmentView(s, environment, c.cwd);
        this.session = {
          server: s,
          serverId: s.id,
          serverName: s.name,
          address: s.address,
          port: s.port,
          environment,
          user,
          build,
          connectedAt: Date.now(),
          tier: env.tier,
          agentAccess: env.agentAccess,
          monitorOnly: this.isMonitorOnly(s.id, c.cwd),
          via,
          token,
          authorizationToken,
          cwd: c.cwd,
        };
        this.changed();
        return this.sessionInfo();
      },
    },

    /** Esquece o login salvo pelo tds-orca (o do TDS-VSCode fica como está). */
    "session.forget": {
      need: "human",
      run: async (p, c) => {
        const s = this.server(p.server, c.cwd);
        this.store.forgetSession(s.id, String(p.environment ?? ""));
        this.changed();
        return { ok: true };
      },
    },

    "session.disconnect": {
      need: "human",
      exclusive: true,
      run: async () => {
        if (!this.session) return { disconnected: false };
        await this.closeMonitor();
        await this.raw(req.disconnect(this.session.token, this.session.serverName), 10_000).catch(() => undefined);
        this.session = undefined;
        this.emit("event", { type: "session", session: null });
        return { disconnected: true };
      },
    },

    compile: {
      need: "compile",
      changesServer: "compilar",
      exclusive: true,
      run: async (p, _c, signal) => this.compile(p, signal),
    },

    "patch.info": {
      need: "read",
      run: async (p) => {
        const file = requireFile(p.file);
        const r = await this.raw<{ patchInfos?: unknown[] }>(req.patchInfo(this.ctx(), toFileUri(file)), 120_000);
        return r?.patchInfos ?? [];
      },
    },

    "patch.validate": {
      need: "read",
      exclusive: true,
      run: async (p) => {
        const file = requireFile(p.file);
        return this.raw(req.patchApply(this.ctx(), toFileUri(file), { validateOnly: true }), 0);
      },
    },

    "patch.apply": {
      need: "admin",
      changesServer: "aplicar pacote",
      exclusive: true,
      run: async (p, _c, signal) => {
        const files: string[] = (Array.isArray(p.files) ? p.files : [p.file]).map(requireFile);
        const results = [];
        for (const file of files) {
          const r = await this.raw<{ error?: number; errorCode?: number; message?: string; returnCode?: number }>(
            req.patchApply(this.ctx(), toFileUri(file), { applyOld: !!p.applyOld }),
            0,
            signal
          );
          this.expireAuthorizationIf(r?.returnCode);
          results.push({ file, ok: !r?.error, message: r?.message ?? "", errorCode: r?.errorCode });
          if (r?.error && !p.continueOnError) break;
        }
        return { ok: results.every((r) => r.ok), results };
      },
    },

    "patch.generate": {
      need: "compile",
      exclusive: true,
      run: async (p) => {
        if (!Array.isArray(p.programs) || !p.programs.length) throw new OpError("invalid_params", "Informe programs (nomes no RPO).");
        if (!p.dest) throw new OpError("invalid_params", "Informe dest (pasta de destino).");
        const r = await this.raw<{ returnCode?: number; message?: string }>(
          req.patchGenerate(this.ctx(), {
            patchDest: toFileUri(resolve(p.dest)),
            patchType: p.patchType ?? 3,
            name: p.name ?? "",
            files: p.programs,
          }),
          0
        );
        this.expireAuthorizationIf(r?.returnCode);
        return r;
      },
    },

    "rpo.info": { need: "read", run: async () => this.raw(req.rpoInfo(this.ctx()), 120_000) },

    "rpo.objects": {
      need: "read",
      run: async (p) => {
        const r = await this.raw<{ objects?: string[] }>(req.inspectorObjects(this.ctx(), !!p.includeTres), 300_000);
        return filterLimit(parseInspectorObjects(r?.objects ?? []), (o) => o.source, p.filter, p.limit);
      },
    },

    "rpo.functions": {
      need: "read",
      run: async (p) => {
        const r = await this.raw<{ functions?: string[] }>(req.inspectorFunctions(this.ctx()), 300_000);
        return filterLimit(parseInspectorFunctions(r?.functions ?? [], p.onlyPublic !== false), (f) => `${f.function} ${f.source}`, p.filter, p.limit);
      },
    },

    "rpo.checkIntegrity": {
      need: "read",
      exclusive: true,
      run: async () => this.raw(req.rpoCheckIntegrity(this.ctx()), 0),
    },

    "rpo.revalidate": { need: "admin", changesServer: "revalidar o RPO", exclusive: true, run: async () => this.raw(req.revalidateRpo(this.ctx()), 0) },

    "rpo.defrag": {
      need: "admin",
      changesServer: "desfragmentar o RPO",
      exclusive: true,
      run: async (p, _c, signal) => {
        const r = await this.raw(req.defragRpo(this.ctx(), !!p.packPatchInfo), 0, signal);
        return r ?? { ok: true };
      },
    },

    /** programs: nomes no RPO; files: arquivos ou pastas locais (como o "Excluir do RPO" do explorer do TDS). */
    "rpo.delete": {
      need: "admin",
      changesServer: "apagar fontes do RPO",
      exclusive: true,
      run: async (p) => {
        const fromFiles = Array.isArray(p.files) && p.files.length ? expandSources(p.files.map((f: unknown) => resolve(String(f)))) : [];
        const programs: string[] = [...(Array.isArray(p.programs) ? p.programs.map(String) : []), ...fromFiles];
        if (!programs.length) throw new OpError("invalid_params", "Nenhum fonte para apagar: informe programs ou files.");
        const r = await this.raw<{ returnCode?: number }>(req.deletePrograms(this.ctx(), programs), 0);
        this.expireAuthorizationIf(r?.returnCode);
        return { ...(r ?? {}), deleted: programs.length, programs };
      },
    },

    "monitor.users": {
      need: "read",
      run: async () => {
        const r = await this.monitor<{ mntUsers?: unknown[]; message?: string }>((c) => req.monitorGetUsers(c));
        if (Array.isArray(r?.mntUsers)) return r.mntUsers;
        if (r?.message && r.message !== "OK") throw new OpError("failed", `O AppServer não devolveu os usuários: ${r.message}`);
        return [];
      },
    },

    /** Novas conexões bloqueadas? (o cadeado do monitor do TDS) */
    "monitor.status": {
      need: "read",
      run: async () => {
        const r = await this.monitor<{ status?: boolean }>((c) => req.monitorGetConnectionStatus(c));
        // status false = novas conexões bloqueadas. Sem status, não se sabe (null), em vez de supor bloqueado.
        return { locked: typeof r?.status === "boolean" ? !r.status : null };
      },
    },

    "monitor.lock": {
      need: "admin",
      run: async (p) => {
        if (typeof p.lock !== "boolean") throw new OpError("invalid_params", "Informe lock: true para bloquear novas conexões, false para liberar.");
        const lock: boolean = p.lock;
        const r = await this.monitor<{ message?: string }>((c) => req.monitorSetConnectionStatus(c, lock));
        if (r?.message !== undefined && r.message !== "OK") throw new OpError("failed", `O AppServer recusou: ${r.message}`);
        return { locked: p.lock };
      },
    },

    "monitor.message": {
      need: "admin",
      run: async (p) => {
        const users = monitorTargets(p.users);
        if (!p.message || !String(p.message).trim()) throw new OpError("invalid_params", "Informe a mensagem.");
        const results = [];
        for (const u of users) {
          const r = await this.monitor<{ message?: string }>((c) => req.monitorSendMessage(c, u, String(p.message))).catch((e: Error) => ({ message: e.message }));
          results.push({ user: u.username, computer: u.computerName, threadId: u.threadId, message: r?.message ?? "" });
        }
        return { sent: results.length, results };
      },
    },

    /** now: derruba na hora (killUser); sem now, pede ao programa para encerrar (appKillUser). */
    "monitor.kill": {
      need: "admin",
      run: async (p) => {
        const users = monitorTargets(p.users);
        const results = [];
        for (const u of users) {
          const r = await this.monitor<{ message?: string }>((c) => (p.now ? req.monitorKillUser(c, u) : req.monitorAppKillUser(c, u))).catch(
            (e: Error) => ({ message: e.message })
          );
          results.push({ user: u.username, computer: u.computerName, threadId: u.threadId, message: r?.message ?? "" });
        }
        return { now: !!p.now, count: results.length, results };
      },
    },

    "server.info": { need: "read", run: async () => this.raw(req.serverInformations(this.ctx()), 60_000) },

    /** Desliga o AppServer. Só pessoas: nenhuma política libera isto para agentes. */
    "server.stop": {
      need: "human",
      exclusive: true,
      run: async () => {
        // O TDS-VSCode para o servidor pela conexão de monitor.
        const r = await this.monitor<{ message?: string }>((c) => req.stopServer(c));
        if (r?.message !== "OK") throw new OpError("failed", `O AppServer não parou. Retorno: ${r?.message ?? "nenhum"}`);
        this.monitorConn = undefined;
        this.session = undefined;
        this.emit("event", { type: "session", session: null });
        return { stopped: true };
      },
    },

    activity: { need: "none", run: async (p) => this.activity(p.limit ?? 50) },
  };

  /** Diagnóstico da instalação e do cadastro. Com probe, testa cada AppServer (só a validação, sem login). */
  private async doctor(cwd: string | undefined, probe: boolean) {
    type Check = { status: "ok" | "warn" | "error"; title: string; detail?: string; fix?: string };
    const checks: Check[] = [];
    checks.push(
      this.ls.running
        ? { status: "ok", title: `advpls ${this.ls.serverInfo?.version ?? ""}`.trim() }
        : { status: "error", title: "advpls não está rodando", fix: "tdso daemon stop e tente de novo; veja ~/.tds-orca/daemon.log" }
    );
    const tdsFile = tdsServersFile();
    let inv: Inventory | undefined;
    try {
      inv = this.store.inventory(cwd);
    } catch (e) {
      checks.push({ status: "error", title: "Cadastro ilegível", detail: (e as Error).message });
    }
    const fromTds = inv?.servers.filter((s) => s.origin === "tds").length ?? 0;
    checks.push(
      existsSync(tdsFile)
        ? { status: "ok", title: `TDS-VSCode: ${fromTds} servidor(es) lidos de ${tdsFile}`, detail: "Só leitura: o tds-orca nunca altera esse arquivo." }
        : { status: "ok", title: "TDS-VSCode não encontrado", detail: `Sem ${tdsFile}. Cadastre servidores pelo painel ou com tdso server add.` }
    );
    checks.push({ status: "ok", title: `Cadastro do tds-orca: ${ownServersFile()}`, detail: `Logins salvos em ${sessionsFile()} (0600).` });
    if (inv?.projectFile) {
      checks.push({ status: "ok", title: `Projeto: ${inv.projectFile}` });
    } else if (inv?.projectRoot) {
      checks.push({
        status: "warn",
        title: `Projeto ${inv.projectRoot} sem tds-orca.yaml`,
        fix: "Compartilhe com a equipe (painel TDS → Compartilhar, ou tdso share) para que quem clonar já tenha servidores e tipos.",
      });
    }
    for (const w of inv?.warnings ?? []) {
      checks.push({ status: w.kind === "no-includes" || w.kind === "include-missing" ? "error" : "warn", title: w.message });
    }
    if (inv && probe) {
      for (const s of inv.servers) {
        const r = await this.raw<{ build: string }>(req.validation(s.address, s.port, s.type), 15_000).catch(() => undefined);
        checks.push(
          r?.build
            ? {
                status: s.buildVersion && r.build !== s.buildVersion ? "warn" : "ok",
                title: `${s.name} (${s.address}:${s.port}) respondeu: build ${r.build}`,
                detail: s.buildVersion && r.build !== s.buildVersion ? `Cadastrado com build ${s.buildVersion}.` : undefined,
              }
            : { status: "error", title: `${s.name} (${s.address}:${s.port}) não respondeu`, fix: "Confira endereço, porta, VPN e se o AppServer está no ar." }
        );
      }
    }
    return {
      ok: !checks.some((c) => c.status === "error"),
      checks,
      servers: inv?.servers.length ?? 0,
      environments: inv?.servers.reduce((n, s) => n + s.environments.length, 0) ?? 0,
    };
  }

  private expireAuthorizationIf(code?: number): void {
    if (code === AUTHORIZATION_TOKEN_EXPIRED && this.session) {
      this.session.authorizationToken = "";
      this.emit("event", { type: "log", level: 2, message: "Token de autorização expirou; informe um novo RPO token." });
    }
  }

  private async compile(p: Record<string, any>, signal?: AbortSignal): Promise<CompileOutcome> {
    const ctx = this.ctx();
    const session = this.session!;
    const inputs: string[] = Array.isArray(p.files) ? p.files : p.file ? [p.file] : [];
    if (!inputs.length) throw new OpError("invalid_params", "Informe files: caminhos de fontes ou pastas.");
    const files = expandSources(inputs.map((f) => resolve(String(f))));
    if (!files.length) throw new OpError("invalid_params", "Nenhum fonte AdvPL/TLPP encontrado nos caminhos informados.");
    const includes = this.includesFor(session.server);
    if (!includes.length) {
      throw new OpError("invalid_params", `O servidor ${session.serverName} não tem pastas de include. Configure-as antes de compilar.`);
    }

    const diags = new Map<string, Diagnostic[]>();
    const onDiag = (d: { uri: string; diagnostics: Diagnostic[] }) => diags.set(d.uri, d.diagnostics);
    this.ls.on("diagnostics", onDiag);
    try {
      const r = await this.raw<{ returnCode?: number; compileInfos?: { status: string; filePath: string; message: string; detail?: string }[] }>(
        req.compilation(ctx, {
          includeUris: includes.map(toFileUri),
          fileUris: files.map(toFileUri),
          recompile: p.recompile !== false,
          syntaxOnly: !!p.syntaxOnly,
          commitWithErrorOrWarning: !!p.commitWithErrorOrWarning,
          hasAdvplSource: files.some((f) => ADVPL_SOURCE_EXT.has(extname(f).toLowerCase())),
        }),
        0,
        signal
      );
      // O advpls publica os diagnósticos logo após responder.
      await new Promise((r) => setTimeout(r, 300));
      this.expireAuthorizationIf(r?.returnCode);

      const fileResults: CompileFileResult[] = (r?.compileInfos ?? []).map((ci) => ({
        file: ci.filePath?.startsWith("file:") ? fromFileUri(ci.filePath) : ci.filePath,
        status: ci.status,
        message: ci.message,
        detail: ci.detail || undefined,
      }));
      const diagnostics: CompileDiagnostic[] = [];
      for (const [uri, list] of diags) {
        for (const d of list) {
          diagnostics.push({
            file: fromFileUri(uri),
            line: d.range.start.line + 1,
            column: d.range.start.character + 1,
            severity: SEVERITY[d.severity ?? 1],
            message: d.message,
            code: d.code,
          });
        }
      }
      // Um arquivo com status ERROR/FATAL costuma vir também com diagnósticos: só conta se não vier.
      const withDiag = new Set(diagnostics.filter((d) => d.severity === "error").map((d) => d.file));
      const errors =
        diagnostics.filter((d) => d.severity === "error").length +
        fileResults.filter((f) => (f.status === "ERROR" || f.status === "FATAL") && !withDiag.has(f.file)).length;
      const warnings = diagnostics.filter((d) => d.severity === "warning").length;
      return { ok: errors === 0, returnCode: r?.returnCode, files: fileResults, diagnostics, errors, warnings };
    } finally {
      this.ls.off("diagnostics", onDiag);
    }
  }
}

/** Aceita lista, texto com uma entrada por linha ou separado por vírgula/ponto e vírgula. */
function asList(v: unknown): string[] {
  const raw = Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[\r\n;,]+/) : [];
  return [...new Set(raw.map((x) => x.trim()).filter(Boolean))];
}

function requireFile(f: unknown): string {
  if (typeof f !== "string" || !f) throw new OpError("invalid_params", "Informe o arquivo.");
  const p = resolve(f);
  try {
    if (!statSync(p).isFile()) throw new Error();
  } catch {
    throw new OpError("invalid_params", `Arquivo não encontrado: ${p}`);
  }
  return p;
}

/** Pastas viram a lista dos fontes que contêm (recursivo); arquivos passam como estão. */
export function expandSources(paths: string[]): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    let st;
    try {
      st = statSync(p);
    } catch {
      throw new OpError("invalid_params", `Caminho não encontrado: ${p}`);
    }
    if (st.isDirectory()) {
      for (const name of readdirSync(p)) {
        if (name.startsWith(".") || name === "node_modules") continue;
        const child = join(p, name);
        if (statSync(child).isDirectory()) walk(child);
        else if (ADVPL_SOURCE_EXT.has(extname(name).toLowerCase())) out.push(child);
      }
    } else out.push(p);
  };
  paths.forEach(walk);
  return [...new Set(out)];
}

function filterLimit<T>(items: T[], key: (t: T) => string, filter?: string, limit?: number): { total: number; items: T[] } {
  let list = items;
  if (filter) {
    const f = String(filter).toLowerCase();
    list = list.filter((i) => key(i).toLowerCase().includes(f));
  }
  const total = list.length;
  return { total, items: limit ? list.slice(0, Number(limit)) : list };
}

function monitorTargets(v: unknown): MonitorTarget[] {
  const list = Array.isArray(v) ? v : [];
  const users = list
    .filter((u): u is Record<string, unknown> => !!u && typeof u === "object")
    .map((u) => ({
      username: String(u.username ?? ""),
      computerName: String(u.computerName ?? ""),
      threadId: Number(u.threadId),
      server: String(u.server ?? ""),
      environment: String(u.environment ?? ""),
    }))
    .filter((u) => Number.isFinite(u.threadId));
  if (!users.length) throw new OpError("invalid_params", "Informe users: as conexões do monitor (username, computerName, threadId, server, environment).");
  return users;
}

function summarize(method: string, params: Record<string, any>, result: unknown): string {
  switch (method) {
    case "monitor.kill":
    case "monitor.message": {
      const list = Array.isArray(params.users) ? params.users : [];
      const who = list.map((u: { username?: string; threadId?: number }) => `${u.username ?? "?"}#${u.threadId ?? "?"}`).slice(0, 8).join(", ");
      return `${method === "monitor.kill" ? (params.now ? "derrubou" : "desconectou") : "mensagem para"} ${list.length} conexão(ões): ${who}`;
    }
    case "monitor.lock":
      return params.lock ? "novas conexões bloqueadas" : "novas conexões liberadas";
    case "server.stop":
      return "AppServer parado";
    case "compile": {
      const r = result as CompileOutcome;
      const n = Array.isArray(params.files) ? params.files.length : 1;
      return `${n} caminho(s): ${r.errors} erro(s), ${r.warnings} aviso(s)`;
    }
    case "patch.apply":
      return `${(params.files ?? [params.file]).join(", ")}`;
    case "session.connect": {
      const r = result as SessionInfo;
      return `${r.serverName}/${r.environment} (${r.via === "saved-login" ? "login salvo" : r.via === "no-auth" ? "sem senha" : "senha"})`;
    }
    case "environment.setTier":
      return (result as { server: string; environment: string; tier: Tier | null }[])
        .map((r) => `${r.server}/${r.environment} → ${r.tier ? TIER_LABEL[r.tier] : "sem tipo"}`)
        .join(", ");
    case "servers.add":
      return `${params.name} (${params.address}:${params.port})`;
    case "environment.add":
    case "environment.importIni":
    case "servers.update":
    case "servers.link":
    case "policy.set":
    case "project.share":
      return JSON.stringify(result).slice(0, 160);
    case "rpo.delete": {
      const list = (result as { programs?: string[] }).programs ?? [];
      return `${list.length} programa(s): ${list.map((x) => x.split(/[\\/]/).pop()).slice(0, 10).join(", ")}${list.length > 10 ? "…" : ""}`;
    }
    default:
      return "";
  }
}
