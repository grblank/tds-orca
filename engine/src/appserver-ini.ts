import { readFileSync } from "node:fs";

/** Ambiente declarado no appserver.ini (seção com SourcePath). */
export interface IniEnvironment {
  name: string;
  sourcePath?: string;
  rootPath?: string;
  startPath?: string;
  rpoCustom?: string;
  dbAlias?: string;
  dbServer?: string;
  dbDatabase?: string;
}

export interface IniSummary {
  environments: IniEnvironment[];
  /** Porta TCP que o TDS usa (seção do driver ativo, normalmente [TCP]). */
  tcpPort?: number;
  /** Seções REST/HTTP/WebApp, só para mostrar. */
  services: string[];
}

/** Lê o appserver.ini (cp1252). Não guarda nada: devolve só nomes de ambientes e caminhos. */
export function readAppserverIni(file: string): IniSummary {
  return parseAppserverIni(readFileSync(file, "latin1"));
}

export function parseAppserverIni(text: string): IniSummary {
  const sections = new Map<string, { name: string; keys: Map<string, string> }>();
  let current: { name: string; keys: Map<string, string> } | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const sec = /^\[([^\]]+)\]/.exec(line);
    if (sec) {
      const name = sec[1].trim();
      current = sections.get(name.toLowerCase()) ?? { name, keys: new Map() };
      sections.set(name.toLowerCase(), current);
      continue;
    }
    const eq = line.indexOf("=");
    if (!current || eq < 0) continue;
    current.keys.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
  }

  const environments: IniEnvironment[] = [];
  const services: string[] = [];
  for (const { name, keys } of sections.values()) {
    if (keys.has("sourcepath")) {
      environments.push({
        name,
        sourcePath: keys.get("sourcepath"),
        rootPath: keys.get("rootpath"),
        startPath: keys.get("startpath"),
        rpoCustom: keys.get("rpocustom"),
        dbAlias: keys.get("dbalias") ?? keys.get("topalias"),
        dbServer: keys.get("dbserver") ?? keys.get("topserver"),
        dbDatabase: keys.get("dbdatabase") ?? keys.get("topdatabase"),
      });
    } else if (/^(http|httprest|httpv11|httpserver|webapp|webapp\/.*|onstart|https?)$/i.test(name) || keys.has("port") && /rest|http|web/i.test(name)) {
      services.push(name);
    }
  }

  // [Drivers] Active=TCP aponta a seção com a porta; sem ela, tenta [TCP].
  const active = sections.get("drivers")?.keys.get("active")?.split(",")[0]?.trim().toLowerCase() || "tcp";
  const port = Number(sections.get(active)?.keys.get("port") ?? sections.get("tcp")?.keys.get("port"));
  return { environments, tcpPort: Number.isFinite(port) && port > 0 ? port : undefined, services };
}
