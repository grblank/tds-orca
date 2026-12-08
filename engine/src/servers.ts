import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import YAML from "yaml";
import { ownServersFile, sessionsFile, tdsServersFile } from "./paths";
import type { ServerType } from "./protocol";

/** O que um agente de IA pode fazer num ambiente. Pessoas não passam por esta política. */
export type AgentAccess = "none" | "read" | "compile" | "admin";
export const ACCESS_ORDER: AgentAccess[] = ["none", "read", "compile", "admin"];

/** Tipo do ambiente. Sem tipo, o ambiente é tratado como produção. */
export type Tier = "production" | "homolog" | "development";
export const TIERS: Tier[] = ["production", "homolog", "development"];
export const TIER_LABEL: Record<Tier, string> = {
  production: "produção",
  homolog: "homologação",
  development: "desenvolvimento",
};
const TIER_ACCESS: Record<Tier, AgentAccess> = { production: "read", homolog: "compile", development: "compile" };

/** Arquivo do projeto, na raiz do repositório de fontes: servidores e tipos de ambiente, sem senhas nem usuários. */
export const PROJECT_FILE = "tds-orca.yaml";

export type Origin = "project" | "tdso" | "tds";

export interface ServerConfig {
  id: string;
  name: string;
  group?: string;
  type: ServerType;
  address: string;
  port: number;
  buildVersion: string;
  secure: boolean;
  /** Caminhos absolutos, sem repetição. */
  includes: string[];
  environments: string[];
  lastEnvironment?: string;
  lastUser?: string;
  origin: Origin;
  /**
   * Só para monitorar (produção que não se compila daqui): compilar, aplicar pacote e alterar o RPO são
   * recusados para todos, pessoas inclusive. Monitor, informações e consultas ao RPO continuam.
   */
  monitorOnly?: boolean;
}

export interface EnvironmentView {
  name: string;
  tier: Tier | null;
  /** De onde veio o tipo: arquivo do projeto, escolha local ou de um cadastro ligado a este. */
  tierSource: "project" | "user" | "linked" | null;
  /** O tds-orca.yaml propõe um tipo menos restrito que ainda não foi aceito por uma pessoa. */
  pendingTier?: Tier;
  suggestedTier: Tier | null;
  agentAccess: AgentAccess;
  lastUser?: string;
  /** Há login salvo (do tds-orca ou do TDS-VSCode) para entrar sem senha. */
  savedLogin: boolean;
}

export interface ServerView extends Omit<ServerConfig, "environments"> {
  environments: EnvironmentView[];
  /** Outros cadastros marcados como o mesmo AppServer. */
  linkedWith: string[];
  missingIncludes: string[];
}

export type WarningKind =
  | "duplicate"
  | "includes-differ"
  | "include-missing"
  | "no-includes"
  | "unclassified"
  | "project-pending";
export interface Warning {
  id: string;
  kind: WarningKind;
  message: string;
  servers: string[];
}

export interface Inventory {
  projectRoot: string | null;
  projectFile: string | null;
  servers: ServerView[];
  warnings: Warning[];
}

// ------------------------------------------------------------------ arquivos

interface ServerRecord {
  id: string;
  name: string;
  group?: string;
  type: ServerType;
  address: string;
  port: number;
  buildVersion: string;
  secure: boolean;
  includes: string[];
  environments: string[];
}

interface UserFile {
  version: 2;
  /** Servidores cadastrados pelo tds-orca. */
  servers: ServerRecord[];
  /** Ajustes locais sobre qualquer servidor (inclusive do TDS e do projeto). */
  overrides: Record<string, Partial<Pick<ServerRecord, "name" | "group" | "includes">>>;
  extraEnvironments: Record<string, string[]>;
  hiddenEnvironments: Record<string, string[]>;
  hiddenServers: string[];
  tiers: Record<string, Record<string, Tier>>;
  /** Tipos do tds-orca.yaml que uma pessoa aceitou ("id:ambiente" → tipo). */
  acceptedProject: Record<string, Tier>;
  /** alias → servidor principal (o mesmo AppServer cadastrado duas vezes). */
  links: Record<string, string>;
  /** Pares "a|b" que a pessoa disse não serem o mesmo servidor. */
  notLinked: string[];
  dismissed: string[];
  agentAccess: Record<string, { default?: AgentAccess; environments?: Record<string, AgentAccess> }>;
  includes: string[];
  /** Servidores marcados "só monitorar" aqui. */
  monitorOnly: string[];
  /**
   * Servidores que o tds-orca.yaml já marcou "só monitorar". Fica valendo mesmo se o arquivo deixar de dizer:
   * o arquivo do projeto só aperta sozinho; desmarcar é com uma pessoa (servers.setMonitorOnly).
   */
  projectMonitorOnly: string[];
}

interface ProjectServer {
  id: string;
  name: string;
  group?: string;
  type?: string;
  address: string;
  port: number;
  secure?: boolean;
  build?: string;
  includes?: string[];
  environments?: Record<string, Tier | null> | string[];
  sameAs?: string;
  monitorOnly?: boolean;
}

interface SavedSession {
  token: string;
  user: string;
  at: number;
}

function readJson<T>(file: string): T | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function writePrivate(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, file);
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

const TYPE_ALIASES: Record<string, ServerType> = {
  protheus: "totvs_server_protheus",
  logix: "totvs_server_logix",
  totvstec: "totvs_server_totvstec",
};
export function normalizeType(t: unknown): ServerType {
  const s = String(t ?? "protheus").toLowerCase();
  return (s.startsWith("totvs_server_") ? s : TYPE_ALIASES[s] ?? "totvs_server_protheus") as ServerType;
}
function shortType(t: ServerType): string {
  return t.replace("totvs_server_", "");
}

function uniquePaths(list: string[], base?: string): string[] {
  const out: string[] = [];
  for (const p of list) {
    if (!p || !String(p).trim()) continue;
    const abs = isAbsolute(p) ? resolve(p) : resolve(base ?? process.cwd(), p);
    if (!out.includes(abs)) out.push(abs);
  }
  return out;
}

/** Sobe a partir de `cwd` até achar o tds-orca.yaml. */
export function findProjectFile(cwd?: string): string | null {
  if (!cwd) return null;
  let dir = resolve(cwd);
  for (;;) {
    const f = join(dir, PROJECT_FILE);
    if (existsSync(f)) return f;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Raiz do projeto: onde está o tds-orca.yaml ou, sem ele, a raiz do repositório git. */
export function findProjectRoot(cwd?: string): string | null {
  const f = findProjectFile(cwd);
  if (f) return dirname(f);
  if (!cwd) return null;
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

const PROD = /prod|produ[cç][aã]o|\bprd\b|oficial|live/i;
const HML = /hml|homolog|teste|test|\bqa\b|stag|treina|valida/i;
const DEV = /\bdev|desenv|local|sandbox|sbx/i;
/** Palpite pelo nome: só sugestão, a pessoa confirma. Ambiente pesa mais que o servidor. */
export function suggestTier(serverName: string, environment: string): Tier | null {
  for (const s of [environment, serverName]) {
    if (PROD.test(s)) return "production";
    if (HML.test(s)) return "homolog";
    if (DEV.test(s)) return "development";
  }
  return null;
}

/** Posição na escala de restrição: produção 0 (mais restrito), desenvolvimento 2. Sem tipo conta como produção. */
export function rank(t: Tier | undefined | null): number {
  return t ? TIERS.indexOf(t) : 0;
}
/** O mais restrito de dois tipos; `undefined` não conta. */
export function strictest(a: Tier | undefined, b: Tier | undefined): Tier | undefined {
  if (!a) return b;
  if (!b) return a;
  return rank(a) <= rank(b) ? a : b;
}

export function accessAllows(have: AgentAccess, need: AgentAccess): boolean {
  return ACCESS_ORDER.indexOf(have) >= ACCESS_ORDER.indexOf(need);
}

// ------------------------------------------------------------------ store

export class ServerStore {
  // ---------- leitura dos três lugares

  private loadUser(): UserFile {
    const f = readJson<Partial<UserFile> & { version?: number }>(ownServersFile()) ?? {};
    return {
      version: 2,
      servers: f.servers ?? [],
      overrides: f.overrides ?? {},
      extraEnvironments: f.extraEnvironments ?? {},
      hiddenEnvironments: f.hiddenEnvironments ?? {},
      hiddenServers: f.hiddenServers ?? [],
      tiers: f.tiers ?? {},
      acceptedProject: f.acceptedProject ?? {},
      links: f.links ?? {},
      notLinked: f.notLinked ?? [],
      dismissed: f.dismissed ?? [],
      agentAccess: f.agentAccess ?? {},
      includes: f.includes ?? [],
      monitorOnly: f.monitorOnly ?? [],
      projectMonitorOnly: f.projectMonitorOnly ?? [],
    };
  }

  private saveUser(data: UserFile): void {
    writePrivate(ownServersFile(), JSON.stringify(data, null, 2) + "\n");
  }

  private mutateUser(fn: (u: UserFile) => void): void {
    const u = this.loadUser();
    fn(u);
    this.saveUser(u);
  }

  private loadTds(): { servers: (ServerRecord & { lastEnvironment?: string; lastUser?: string })[]; tokens: Map<string, string>; includes: string[] } {
    const raw = readJson<Record<string, any>>(tdsServersFile());
    const tokens = new Map<string, string>();
    const st = raw?.savedTokens;
    const entries: [string, any][] = Array.isArray(st) ? st : st && typeof st === "object" ? Object.entries(st) : [];
    for (const [k, v] of entries) if (typeof v?.token === "string") tokens.set(k, v.token);
    // Cada cadastro guarda também o token da última sessão, do último ambiente usado.
    for (const c of raw?.configurations ?? []) {
      const key = `${c?.id}:${c?.environment}`;
      if (typeof c?.token === "string" && c.token && typeof c.environment === "string" && !tokens.has(key)) tokens.set(key, c.token);
    }
    const servers = (raw?.configurations ?? [])
      .filter((s: any) => s && typeof s.address === "string" && s.port !== undefined)
      .map((s: any) => ({
        id: String(s.id ?? `${s.address}:${s.port}`),
        name: String(s.name ?? s.address),
        group: typeof s.group === "string" && s.group.trim() ? s.group.trim() : undefined,
        type: normalizeType(s.type),
        address: s.address,
        port: Number(s.port),
        buildVersion: String(s.buildVersion ?? ""),
        secure: s.secure === true || s.secure === 1,
        includes: Array.isArray(s.includes) ? s.includes : [],
        environments: Array.isArray(s.environments) ? s.environments.map(String) : [],
        lastEnvironment: typeof s.environment === "string" ? s.environment : undefined,
        lastUser: typeof s.username === "string" ? s.username : undefined,
      }));
    return { servers, tokens, includes: (raw?.includes ?? []).filter((x: unknown) => typeof x === "string" && x) };
  }

  private loadProject(cwd?: string): { root: string; file: string; servers: ProjectServer[]; doc: Record<string, unknown> } | null {
    const file = findProjectFile(cwd);
    if (!file) return null;
    let doc: Record<string, unknown> = {};
    try {
      doc = (YAML.parse(readFileSync(file, "utf8")) as Record<string, unknown>) ?? {};
    } catch (e) {
      throw new Error(`${file} inválido: ${(e as Error).message}`);
    }
    const servers = Array.isArray(doc.servers) ? (doc.servers as ProjectServer[]) : [];
    return { root: dirname(file), file, servers, doc };
  }

  private loadSessions(): Record<string, SavedSession> {
    return readJson<Record<string, SavedSession>>(sessionsFile()) ?? {};
  }

  // ---------- visão unificada

  /** Servidores de todas as fontes. Ordem de precedência: projeto, tds-orca, TDS-VSCode. */
  list(cwd?: string): ServerConfig[] {
    return this.merge(cwd).servers;
  }

  private merge(cwd?: string) {
    const user = this.loadUser();
    const tds = this.loadTds();
    const project = this.loadProject(cwd);
    const byId = new Map<string, ServerConfig>();
    const projectTiers = new Map<string, Record<string, Tier>>();
    const projectLinks: Record<string, string> = {};
    const projectMonitor = new Set<string>();

    const put = (s: ServerConfig) => {
      const prev = byId.get(s.id);
      if (!prev) {
        byId.set(s.id, s);
        return;
      }
      for (const e of s.environments) if (!prev.environments.includes(e)) prev.environments.push(e);
      if (!prev.includes.length) prev.includes = s.includes;
      prev.group ??= s.group;
      prev.lastEnvironment ??= s.lastEnvironment;
      prev.lastUser ??= s.lastUser;
      if (!prev.buildVersion) prev.buildVersion = s.buildVersion;
    };

    for (const p of project?.servers ?? []) {
      if (!p?.id || !p.address) continue;
      const envs = Array.isArray(p.environments) ? p.environments.map(String) : Object.keys(p.environments ?? {});
      if (p.environments && !Array.isArray(p.environments)) {
        const t: Record<string, Tier> = {};
        for (const [e, tier] of Object.entries(p.environments)) if (tier && TIERS.includes(tier)) t[e] = tier;
        projectTiers.set(p.id, t);
      }
      if (p.sameAs) projectLinks[p.id] = p.sameAs;
      if (p.monitorOnly === true) projectMonitor.add(String(p.id));
      put({
        id: String(p.id),
        name: String(p.name ?? p.address),
        group: p.group,
        type: normalizeType(p.type),
        address: p.address,
        port: Number(p.port),
        buildVersion: p.build ?? "",
        secure: p.secure !== false,
        includes: uniquePaths(p.includes ?? [], project!.root),
        environments: envs,
        origin: "project",
      });
    }
    for (const s of user.servers) put({ ...s, includes: uniquePaths(s.includes), environments: [...s.environments], origin: "tdso" });
    for (const s of tds.servers) put({ ...s, includes: uniquePaths(s.includes), environments: [...s.environments], origin: "tds" });

    // O que o tds-orca.yaml marcou como "só monitorar" fica guardado: tirar do arquivo não desmarca.
    const latch = [...projectMonitor].filter((id) => !user.projectMonitorOnly.includes(id));
    if (latch.length) {
      user.projectMonitorOnly.push(...latch);
      this.mutateUser((u) => {
        for (const id of latch) if (!u.projectMonitorOnly.includes(id)) u.projectMonitorOnly.push(id);
      });
    }

    const servers: ServerConfig[] = [];
    for (const s of byId.values()) {
      if (user.hiddenServers.includes(s.id)) continue;
      s.monitorOnly = user.monitorOnly.includes(s.id) || user.projectMonitorOnly.includes(s.id) || projectMonitor.has(s.id);
      const o = user.overrides[s.id];
      if (o?.name) s.name = o.name;
      if (o?.group !== undefined) s.group = o.group || undefined;
      if (o?.includes) s.includes = uniquePaths(o.includes);
      for (const e of user.extraEnvironments[s.id] ?? []) if (!s.environments.includes(e)) s.environments.push(e);
      const hidden = user.hiddenEnvironments[s.id] ?? [];
      s.environments = s.environments.filter((e) => !hidden.includes(e));
      servers.push(s);
    }
    servers.sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "") || a.name.localeCompare(b.name));
    return { user, tds, project, servers, projectTiers, projectLinks, projectMonitor };
  }

  /** Grupos de cadastros que são o mesmo AppServer (ligações locais + sameAs do projeto). */
  private linkGroups(links: Record<string, string>): (id: string) => string[] {
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      const p = parent.get(x) ?? x;
      if (p === x) return x;
      const r = find(p);
      parent.set(x, r);
      return r;
    };
    for (const [a, b] of Object.entries(links)) parent.set(find(a), find(b));
    const ids = new Set([...Object.keys(links), ...Object.values(links)]);
    return (id: string) => [...ids].filter((x) => x !== id && find(x) === find(id));
  }

  inventory(cwd?: string): Inventory {
    const m = this.merge(cwd);
    const sessions = this.loadSessions();
    const links = { ...m.projectLinks, ...m.user.links };
    const groupOf = this.linkGroups(links);
    const byId = new Map(m.servers.map((s) => [s.id, s]));

    const pending: { id: string; env: string; tier: Tier }[] = [];
    /** Tipo de um cadastro sozinho, sem olhar as ligações. */
    const ownTier = (id: string, env: string): { tier?: Tier; source: "project" | "user"; pending?: Tier } => {
      const u = m.user.tiers[id]?.[env];
      const p = m.projectTiers.get(id)?.[env];
      const a = m.user.acceptedProject[`${id}:${env}`];
      const base = strictest(u, a);
      if (!p) return { tier: base, source: u && base === u ? "user" : "project" };
      // Agentes editam arquivos do repositório: o tds-orca.yaml só aperta sozinho. Afrouxar exige uma pessoa.
      if (p === a || rank(p) <= rank(base ?? "production")) {
        const tier = strictest(u, p);
        return { tier, source: tier === p ? "project" : "user" };
      }
      const wouldBe = strictest(u, p);
      return { tier: base, source: u && base === u ? "user" : "project", pending: wouldBe !== (base ?? null) ? p : undefined };
    };
    const tierOf = (id: string, env: string): { tier: Tier | null; source: EnvironmentView["tierSource"]; pending?: Tier } => {
      const self = ownTier(id, env);
      let best: { tier: Tier | null; source: EnvironmentView["tierSource"] } = { tier: self.tier ?? null, source: self.tier ? self.source : null };
      // O mesmo AppServer cadastrado duas vezes tem um tipo só: o mais restrito entre os cadastros.
      for (const other of groupOf(id)) {
        const t = ownTier(other, env).tier;
        if (t && (!best.tier || rank(t) < rank(best.tier))) best = { tier: t, source: "linked" };
      }
      return { ...best, pending: self.pending };
    };

    const views: ServerView[] = m.servers.map((s) => ({
      ...s,
      // O mesmo AppServer cadastrado duas vezes: se um cadastro é só para monitorar, os dois são.
      monitorOnly: !!s.monitorOnly || groupOf(s.id).some((x) => byId.get(x)?.monitorOnly),
      linkedWith: groupOf(s.id).filter((x) => byId.has(x)),
      missingIncludes: s.includes.filter((p) => !isDir(p)),
      environments: s.environments.map((name) => {
        const t = tierOf(s.id, name);
        const own = sessions[`${s.id}:${name}`];
        if (t.pending) pending.push({ id: s.id, env: name, tier: t.pending });
        return {
          name,
          tier: t.tier,
          tierSource: t.source,
          pendingTier: t.pending,
          suggestedTier: suggestTier(s.name, name),
          agentAccess: this.accessFor(m.user, groupOf, s.id, name, t.tier),
          lastUser: own?.user ?? (s.lastEnvironment === name ? s.lastUser : undefined) ?? s.lastUser,
          savedLogin: !!own || m.tds.tokens.has(`${s.id}:${name}`),
        };
      }),
    }));

    return {
      projectRoot: m.project?.root ?? findProjectRoot(cwd),
      projectFile: m.project?.file ?? null,
      servers: views,
      warnings: this.warnings(views, m.user, m.tds.includes, pending),
    };
  }

  private accessFor(user: UserFile, groupOf: (id: string) => string[], id: string, env: string, tier: Tier | null): AgentAccess {
    for (const sid of [id, ...groupOf(id)]) {
      const p = user.agentAccess[sid];
      const explicit = p?.environments?.[env] ?? p?.default;
      if (explicit) return explicit;
    }
    // Sem tipo: tratado como produção.
    return TIER_ACCESS[tier ?? "production"];
  }

  private warnings(servers: ServerView[], user: UserFile, globalIncludes: string[], pending: { id: string; env: string; tier: Tier }[]): Warning[] {
    const out: Warning[] = [];
    const pairKey = (a: string, b: string) => [a, b].sort().join("|");

    for (let i = 0; i < servers.length; i++) {
      for (let j = i + 1; j < servers.length; j++) {
        const a = servers[i];
        const b = servers[j];
        if (a.linkedWith.includes(b.id) || user.notLinked.includes(pairKey(a.id, b.id))) continue;
        if (a.port !== b.port || a.address === b.address || !a.buildVersion || a.buildVersion !== b.buildVersion) continue;
        const common = a.environments.map((e) => e.name).filter((e) => b.environments.some((x) => x.name === e));
        if (!common.length) continue;
        out.push({
          id: `dup:${pairKey(a.id, b.id)}`,
          kind: "duplicate",
          servers: [a.id, b.id],
          message: `"${a.name}" (${a.address}) e "${b.name}" (${b.address}) parecem o mesmo AppServer: porta ${a.port}, build ${a.buildVersion} e ambiente ${common.join(", ")} em comum.`,
        });
      }
    }

    // Pasta de include que dois ou mais servidores usam e outro não.
    const withIncludes = servers.filter((s) => s.includes.length);
    const folders = new Map<string, string[]>();
    for (const s of withIncludes) for (const p of s.includes) folders.set(p, [...(folders.get(p) ?? []), s.id]);
    for (const [folder, users] of folders) {
      if (users.length < 2) continue;
      for (const s of withIncludes) {
        if (users.includes(s.id)) continue;
        const names = users.map((id) => `"${servers.find((x) => x.id === id)!.name}"`).join(" e ");
        out.push({
          id: `inc:${s.id}:${folder}`,
          kind: "includes-differ",
          servers: [s.id, ...users],
          message: `"${s.name}" não usa a pasta de include ${basename(folder)}, que ${names} usam.`,
        });
      }
    }

    for (const s of servers) {
      for (const p of s.missingIncludes) {
        out.push({ id: `miss:${s.id}:${p}`, kind: "include-missing", servers: [s.id], message: `"${s.name}": a pasta de include ${p} não existe nesta máquina.` });
      }
      if (!s.includes.length && !globalIncludes.length && !user.includes.length) {
        out.push({ id: `noinc:${s.id}`, kind: "no-includes", servers: [s.id], message: `"${s.name}" não tem pasta de include: a compilação vai falhar.` });
      }
    }

    const filtered = out.filter((w) => !user.dismissed.includes(w.id));
    if (pending.length) {
      const name = (id: string) => servers.find((s) => s.id === id)?.name ?? id;
      filtered.push({
        id: "project-pending",
        kind: "project-pending",
        servers: [...new Set(pending.map((p) => p.id))],
        message:
          `O ${PROJECT_FILE} do projeto define ${pending.map((p) => `${name(p.id)}/${p.env} como ${TIER_LABEL[p.tier]}`).join(", ")}. ` +
          `Isso libera mais para agentes de IA, então só vale depois que você aceitar.`,
      });
    }
    const unclassified = servers.flatMap((s) => s.environments.filter((e) => !e.tier).map((e) => `${s.name}/${e.name}`));
    if (unclassified.length) {
      filtered.push({
        id: "unclassified",
        kind: "unclassified",
        servers: [],
        message: `${unclassified.length} ambiente(s) sem tipo (${unclassified.slice(0, 6).join(", ")}${unclassified.length > 6 ? "…" : ""}). Até você dizer o tipo, agentes tratam como produção.`,
      });
    }
    return filtered;
  }

  /** Por id ou nome (sem diferenciar maiúsculas). */
  find(idOrName: string, cwd?: string): ServerConfig | undefined {
    const all = this.list(cwd);
    return all.find((s) => s.id === idOrName) ?? all.find((s) => s.name.toLowerCase() === idOrName.toLowerCase());
  }

  environmentView(server: ServerConfig, environment: string, cwd?: string): EnvironmentView {
    const v = this.inventory(cwd).servers.find((s) => s.id === server.id)?.environments.find((e) => e.name === environment);
    return (
      v ?? {
        name: environment,
        tier: null,
        tierSource: null,
        suggestedTier: suggestTier(server.name, environment),
        agentAccess: "read",
        savedLogin: false,
      }
    );
  }

  agentAccess(server: ServerConfig, environment: string, cwd?: string): AgentAccess {
    return this.environmentView(server, environment, cwd).agentAccess;
  }

  globalIncludes(): string[] {
    const own = this.loadUser().includes;
    return own.length ? own : this.loadTds().includes;
  }

  // ---------- escrita (sempre no arquivo do tds-orca; o do TDS-VSCode nunca é alterado)

  add(s: Omit<ServerRecord, "id"> & { id?: string }, cwd?: string): ServerConfig {
    if (this.list(cwd).some((x) => x.name.toLowerCase() === s.name.toLowerCase())) {
      throw new Error(`Já existe um servidor chamado "${s.name}"`);
    }
    const rec: ServerRecord = { ...s, id: s.id ?? randomBytes(15).toString("hex"), includes: uniquePaths(s.includes, cwd) };
    this.mutateUser((u) => u.servers.push(rec));
    return { ...rec, origin: "tdso" };
  }

  update(id: string, fields: Partial<Pick<ServerRecord, "name" | "group" | "includes" | "address" | "port">>, cwd?: string): void {
    const includes = fields.includes ? uniquePaths(fields.includes, cwd) : undefined;
    this.mutateUser((u) => {
      const own = u.servers.find((s) => s.id === id);
      if (own) {
        Object.assign(own, fields, includes ? { includes } : {});
        return;
      }
      if (fields.address !== undefined || fields.port !== undefined) {
        throw new Error("Endereço e porta de servidores do TDS ou do projeto não mudam por aqui.");
      }
      u.overrides[id] = { ...u.overrides[id], ...fields, ...(includes ? { includes } : {}) };
    });
  }

  /** Remove um servidor do tds-orca; um do TDS ou do projeto só deixa de aparecer. */
  remove(id: string): "removed" | "hidden" {
    let result: "removed" | "hidden" = "hidden";
    this.mutateUser((u) => {
      const before = u.servers.length;
      u.servers = u.servers.filter((s) => s.id !== id);
      if (u.servers.length < before) result = "removed";
      else if (!u.hiddenServers.includes(id)) u.hiddenServers.push(id);
    });
    return result;
  }

  addEnvironment(id: string, environment: string): void {
    this.mutateUser((u) => {
      u.hiddenEnvironments[id] = (u.hiddenEnvironments[id] ?? []).filter((e) => e !== environment);
      const own = u.servers.find((s) => s.id === id);
      if (own) {
        if (!own.environments.includes(environment)) own.environments.push(environment);
      } else {
        const list = (u.extraEnvironments[id] ??= []);
        if (!list.includes(environment)) list.push(environment);
      }
    });
  }

  removeEnvironment(id: string, environment: string): void {
    this.mutateUser((u) => {
      const own = u.servers.find((s) => s.id === id);
      if (own) own.environments = own.environments.filter((e) => e !== environment);
      u.extraEnvironments[id] = (u.extraEnvironments[id] ?? []).filter((e) => e !== environment);
      const hidden = (u.hiddenEnvironments[id] ??= []);
      if (!own && !hidden.includes(environment)) hidden.push(environment);
    });
  }

  setTier(id: string, environment: string, tier: Tier | null): void {
    this.mutateUser((u) => {
      const t = (u.tiers[id] ??= {});
      if (tier) t[environment] = tier;
      else delete t[environment];
    });
  }

  /**
   * Marca ou desmarca "só monitorar". Desmarcar o que o tds-orca.yaml marca não dá: o arquivo do projeto vale
   * para a equipe toda (tire de lá). Quem chama garante que desmarcar seja coisa de pessoa.
   */
  setMonitorOnly(id: string, on: boolean, cwd?: string): void {
    if (!on && this.merge(cwd).projectMonitor.has(id)) {
      throw new Error(`O ${PROJECT_FILE} do projeto marca este servidor como "só monitorar". Para liberar, tire o monitorOnly de lá.`);
    }
    this.mutateUser((u) => {
      u.monitorOnly = u.monitorOnly.filter((x) => x !== id);
      u.projectMonitorOnly = u.projectMonitorOnly.filter((x) => x !== id);
      if (on) u.monitorOnly.push(id);
    });
  }

  /** Aceita os tipos do tds-orca.yaml (inclusive os que afrouxam). Só uma pessoa faz isso. */
  acceptProject(cwd?: string): number {
    const m = this.merge(cwd);
    let n = 0;
    this.mutateUser((u) => {
      for (const [id, envs] of m.projectTiers) {
        for (const [env, tier] of Object.entries(envs)) {
          if (u.acceptedProject[`${id}:${env}`] !== tier) n++;
          u.acceptedProject[`${id}:${env}`] = tier;
        }
      }
    });
    return n;
  }

  link(alias: string, main: string): void {
    if (alias === main) throw new Error("Escolha dois servidores diferentes.");
    this.mutateUser((u) => {
      u.links[alias] = main;
      u.notLinked = u.notLinked.filter((k) => k !== [alias, main].sort().join("|"));
    });
  }

  unlink(id: string): void {
    this.mutateUser((u) => {
      delete u.links[id];
      for (const [k, v] of Object.entries(u.links)) if (v === id) delete u.links[k];
    });
  }

  markNotSame(a: string, b: string): void {
    this.mutateUser((u) => {
      const k = [a, b].sort().join("|");
      if (!u.notLinked.includes(k)) u.notLinked.push(k);
    });
  }

  dismiss(warningId: string): void {
    this.mutateUser((u) => {
      if (!u.dismissed.includes(warningId)) u.dismissed.push(warningId);
    });
  }

  setAgentAccess(serverId: string, access: AgentAccess, environment?: string): void {
    this.mutateUser((u) => {
      const p = (u.agentAccess[serverId] ??= {});
      if (environment) (p.environments ??= {})[environment] = access;
      else p.default = access;
    });
  }

  // ---------- logins salvos (tokens de reconexão do advpls)

  /** Tokens para entrar sem senha, do mais confiável ao menos: o do tds-orca, depois o do TDS-VSCode. */
  savedTokens(serverId: string, environment: string): { token: string; from: "tdso" | "tds" }[] {
    const out: { token: string; from: "tdso" | "tds" }[] = [];
    const own = this.loadSessions()[`${serverId}:${environment}`];
    if (own?.token) out.push({ token: own.token, from: "tdso" });
    const tds = this.loadTds().tokens.get(`${serverId}:${environment}`);
    if (tds && tds !== own?.token) out.push({ token: tds, from: "tds" });
    return out;
  }

  saveSession(serverId: string, environment: string, token: string, user: string): void {
    const s = this.loadSessions();
    s[`${serverId}:${environment}`] = { token, user, at: Date.now() };
    writePrivate(sessionsFile(), JSON.stringify(s, null, 2) + "\n");
  }

  forgetSession(serverId: string, environment: string): void {
    const s = this.loadSessions();
    if (!(`${serverId}:${environment}` in s)) return;
    delete s[`${serverId}:${environment}`];
    writePrivate(sessionsFile(), JSON.stringify(s, null, 2) + "\n");
  }

  // ---------- compartilhar com a equipe

  /**
   * Grava (ou atualiza) o tds-orca.yaml na raiz do projeto: servidores, tipos de ambiente, includes
   * relativos e ligações. Nunca leva usuário, senha ou token.
   */
  exportProject(cwd: string, serverIds?: string[], markAccepted = true): { file: string; servers: number; created: boolean } {
    const root = findProjectRoot(cwd);
    if (!root) throw new Error("Abra a pasta de um repositório de fontes (git) para compartilhar a configuração.");
    const inv = this.inventory(cwd);
    const file = join(root, PROJECT_FILE);
    const created = !existsSync(file);
    const doc = created ? new YAML.Document({}) : YAML.parseDocument(readFileSync(file, "utf8"));
    const links = this.loadUser().links;
    const chosen = inv.servers.filter((s) => !serverIds || serverIds.includes(s.id));
    const rel = (p: string) => {
      const r = relative(root, p);
      return r && !r.startsWith("..") && !isAbsolute(r) ? `./${r.split(sep).join("/")}` : p;
    };
    const servers = chosen.map((s) => {
      const out: Record<string, unknown> = { id: s.id, name: s.name };
      if (s.group) out.group = s.group;
      out.type = shortType(s.type);
      out.address = s.address;
      out.port = s.port;
      out.secure = s.secure;
      if (s.buildVersion) out.build = s.buildVersion;
      out.includes = s.includes.map(rel);
      out.environments = Object.fromEntries(s.environments.map((e) => [e.name, e.tier]));
      if (links[s.id] && chosen.some((x) => x.id === links[s.id])) out.sameAs = links[s.id];
      if (s.monitorOnly) out.monitorOnly = true;
      return out;
    });
    if (created) {
      doc.commentBefore =
        " Servidores Protheus deste repositório (tds-orca). Sem usuários, senhas ou tokens: cada pessoa entra com o seu login.\n" +
        " Tipos de ambiente: production, homolog, development. Sem tipo, agentes de IA tratam o ambiente como produção.";
      doc.set("version", 1);
    }
    doc.set("servers", servers);
    writeFileSync(file, doc.toString({ lineWidth: 0 }));
    // Quem compartilhou já concorda com o que gravou.
    if (markAccepted) this.mutateUser((u) => {
      for (const s of chosen) for (const e of s.environments) if (e.tier) u.acceptedProject[`${s.id}:${e.name}`] = e.tier;
    });
    return { file, servers: servers.length, created };
  }
}

/**
 * Pastas de include prováveis: as que outros servidores já usam e, no repositório aberto, pastas com
 * arquivos .ch/.th (até 4 níveis). Só sugestão; a pessoa escolhe.
 */
export function suggestIncludes(inv: Inventory): { path: string; reason: string }[] {
  const out = new Map<string, { path: string; reason: string; score: number }>();
  for (const s of inv.servers) {
    for (const p of s.includes) {
      if (!isDir(p)) continue;
      const prev = out.get(p);
      out.set(p, { path: p, reason: prev ? `${prev.reason}, ${s.name}` : `usada por ${s.name}`, score: 1_000_000 + (prev?.score ?? 0) });
    }
  }
  if (inv.projectRoot) {
    let budget = 5000;
    const walk = (dir: string, depth: number) => {
      if (depth > 4 || budget-- <= 0) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      const headers = entries.filter((e) => e.isFile() && /\.(ch|th)$/i.test(e.name)).length;
      if (headers && !out.has(dir)) out.set(dir, { path: dir, reason: `${headers} arquivo(s) .ch/.th no repositório`, score: headers });
      for (const e of entries) {
        if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") walk(join(dir, e.name), depth + 1);
      }
    };
    walk(inv.projectRoot, 0);
  }
  return [...out.values()].sort((a, b) => b.score - a.score).map(({ path, reason }) => ({ path, reason }));
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
