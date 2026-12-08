import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Pasta de estado do tds-orca (sobrescrevível por TDSO_HOME, útil em testes). */
export function tdsoHome(): string {
  return process.env.TDSO_HOME || join(homedir(), ".tds-orca");
}

/** Arquivo de servidores do TDS-VSCode. Lido, nunca escrito. */
export function tdsServersFile(): string {
  return process.env.TDSO_TDS_SERVERS || join(homedir(), ".totvsls", "servers.json");
}

export function ownServersFile(): string {
  return join(tdsoHome(), "servers.json");
}

/** Tokens de reconexão do tds-orca (como o savedTokens do TDS-VSCode). Arquivo 0600. */
export function sessionsFile(): string {
  return join(tdsoHome(), "sessions.json");
}

export function daemonSocketPath(): string {
  if (process.platform === "win32") {
    const user = (process.env.USERNAME || "user").replace(/[^A-Za-z0-9_-]/g, "_");
    return `\\\\.\\pipe\\tds-orca-${user}`;
  }
  const preferred = join(tdsoHome(), "daemon.sock");
  // sun_path tem ~104-108 bytes. Caminho longo: pasta privada (0700) em /tmp, uma por TDSO_HOME.
  if (Buffer.byteLength(preferred) <= 100) return preferred;
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const dir = join("/tmp", `tds-orca-${uid}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const hash = createHash("sha256").update(tdsoHome()).digest("hex").slice(0, 12);
  return join(dir, `${hash}.sock`);
}

export function daemonLogFile(): string {
  return join(tdsoHome(), "daemon.log");
}

/**
 * Converte um caminho local na URI que o advpls espera, no mesmo formato de
 * `vscode.Uri.file(p).toString()` (o TDS-VSCode envia assim).
 */
export function toFileUri(path: string): string {
  const href = pathToFileURL(path).href;
  // vscode.Uri: letra do drive minúscula e ':' codificado (file:///c%3A/...)
  return href.replace(/^file:\/\/\/([A-Za-z]):/, (_m, d: string) => `file:///${d.toLowerCase()}%3A`);
}

export function fromFileUri(uri: string): string {
  try {
    const u = new URL(uri.replace(/^file:\/\/\/([a-zA-Z])%3A/i, "file:///$1:"));
    let p = decodeURIComponent(u.pathname);
    if (process.platform === "win32") p = p.replace(/^\//, "").replace(/\//g, "\\");
    return p;
  } catch {
    return uri;
  }
}
