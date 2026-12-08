// Ler, editar e gravar fontes AdvPL/TLPP em cp1252 (Windows-1252), para agentes de IA.
// As ferramentas de arquivo dos agentes (Read/Edit/Write) leem e gravam UTF-8: num fonte cp1252 cada acento vira
// U+FFFD e a gravação perde o byte. Estas funções (expostas no MCP como tds_source_*) preservam os bytes, o fim de
// linha do arquivo e recusam caracteres que o cp1252 não tem, em vez de trocá-los por "?".
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, resolve } from "node:path";

/** Extensões tratadas como fonte TOTVS (cp1252). As mesmas do editor cp1252 do plugin. */
export const CP1252_EXT = new Set([".prw", ".prx", ".prg", ".ppx", ".ppp", ".tlpp", ".apw", ".aph", ".ahu", ".apl", ".ch", ".th"]);

const FROM_BYTE: string[] = [];
const TO_BYTE = new Map<number, number>();
{
  const dec = new TextDecoder("windows-1252");
  for (let b = 0; b < 256; b++) {
    const ch = dec.decode(new Uint8Array([b]));
    FROM_BYTE.push(ch);
    TO_BYTE.set(ch.charCodeAt(0), b);
  }
}

export class SourceError extends Error {}

export function decodeCp1252(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    const end = Math.min(bytes.length, i + 8192);
    const part = new Array<string>(end - i);
    for (let j = i; j < end; j++) part[j - i] = FROM_BYTE[bytes[j]];
    s += part.join("");
  }
  return s;
}

/** Caracteres que o cp1252 não tem (emoji, setas...), sem repetir. */
export function notCp1252(text: string): string[] {
  const out = new Set<string>();
  for (const ch of text) if (!TO_BYTE.has(ch.charCodeAt(0)) || ch.length > 1) out.add(ch);
  return [...out];
}

export function encodeCp1252(text: string): Buffer {
  const bad = notCp1252(text);
  if (bad.length) {
    throw new SourceError(
      `Caracteres que não existem em cp1252 (a codificação dos fontes TOTVS): ${bad.slice(0, 10).map((c) => JSON.stringify(c)).join(" ")}. ` +
        "Troque por equivalentes (aspas e travessão comuns, letras sem emoji) e tente de novo."
    );
  }
  const out = Buffer.alloc(text.length);
  for (let i = 0; i < text.length; i++) out[i] = TO_BYTE.get(text.charCodeAt(i))!;
  return out;
}

/** Bytes acima de 0x7F que não formam UTF-8 válido: é cp1252 (ou outro de 8 bits). */
export function looksCp1252(bytes: Uint8Array): boolean {
  if (!bytes.some((b) => b > 0x7f)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return false;
  } catch {
    return true;
  }
}

function sourcePath(file: unknown, cwd: string): string {
  if (typeof file !== "string" || !file.trim()) throw new SourceError("Informe file: o caminho do fonte.");
  const path = isAbsolute(file) ? file : resolve(cwd, file);
  if (!CP1252_EXT.has(extname(path).toLowerCase())) {
    throw new SourceError(`${path} não é fonte AdvPL/TLPP (${[...CP1252_EXT].join(" ")}). Para outros arquivos use as ferramentas normais.`);
  }
  return path;
}

interface Loaded {
  path: string;
  text: string;
  eol: "\r\n" | "\n";
  utf8: boolean;
}

function load(path: string): Loaded {
  if (!existsSync(path)) throw new SourceError(`Arquivo não encontrado: ${path}`);
  const bytes = readFileSync(path);
  // Um fonte que alguém já gravou em UTF-8 é lido como UTF-8 e, ao gravar, volta para cp1252.
  const utf8 = bytes.some((b) => b > 0x7f) && !looksCp1252(bytes);
  const raw = utf8 ? new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "") : decodeCp1252(bytes);
  const crlf = (raw.match(/\r\n/g) ?? []).length;
  const lf = (raw.match(/(?<!\r)\n/g) ?? []).length;
  return { path, text: raw.replace(/\r\n/g, "\n"), eol: lf > crlf ? "\n" : "\r\n", utf8 };
}

function save(path: string, text: string, eol: "\r\n" | "\n"): number {
  const bytes = encodeCp1252(eol === "\n" ? text : text.replace(/\r?\n/g, "\r\n"));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return bytes.length;
}

/** Linhas numeradas (como o Read dos agentes), a partir de `offset` (1 = primeira). */
export function readSource(p: { file: unknown; offset?: number; limit?: number }, cwd: string): string {
  const f = load(sourcePath(p.file, cwd));
  const lines = f.text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const from = Math.max(1, Math.floor(p.offset ?? 1));
  const count = Math.max(1, Math.floor(p.limit ?? 2000));
  const slice = lines.slice(from - 1, from - 1 + count);
  const width = String(from + slice.length - 1).length;
  const head =
    `${f.path} (${f.utf8 ? "estava em UTF-8; ao editar, volta para cp1252" : "cp1252"}, ${f.eol === "\r\n" ? "CRLF" : "LF"}, ${lines.length} linhas)` +
    (from > 1 || from - 1 + slice.length < lines.length ? `: linhas ${from} a ${from + slice.length - 1}` : "");
  return [head, ...slice.map((l, i) => `${String(from + i).padStart(width)}\t${l}`)].join("\n");
}

/** Troca `old` por `new` (uma ocorrência, ou todas com `replaceAll`). Texto com \n; o arquivo mantém o fim de linha dele. */
export function editSource(p: { file: unknown; old_string?: unknown; new_string?: unknown; replace_all?: boolean }, cwd: string): string {
  const f = load(sourcePath(p.file, cwd));
  const oldS = typeof p.old_string === "string" ? p.old_string.replace(/\r\n/g, "\n") : "";
  const newS = typeof p.new_string === "string" ? p.new_string.replace(/\r\n/g, "\n") : null;
  if (!oldS) throw new SourceError("Informe old_string (o trecho atual, exato).");
  if (newS === null) throw new SourceError("Informe new_string.");
  if (oldS === newS) throw new SourceError("old_string e new_string são iguais.");
  const n = f.text.split(oldS).length - 1;
  if (n === 0) throw new SourceError("old_string não aparece no arquivo. Leia de novo com tds_source_read e copie o trecho exato (com a indentação).");
  if (n > 1 && !p.replace_all) throw new SourceError(`old_string aparece ${n} vezes. Inclua mais contexto para ficar único, ou use replace_all.`);
  const text = p.replace_all ? f.text.split(oldS).join(newS) : f.text.replace(oldS, () => newS);
  const size = save(f.path, text, f.eol);
  return `${f.path}: ${p.replace_all ? `${n} troca(s)` : "1 troca"}, gravado em cp1252 (${size} bytes)${f.utf8 ? "; estava em UTF-8 e foi convertido" : ""}.`;
}

/** Cria ou substitui um fonte inteiro, em cp1252 e CRLF (o padrão TOTVS) ou no fim de linha que o arquivo já usa. */
export function writeSource(p: { file: unknown; content?: unknown }, cwd: string): string {
  const path = sourcePath(p.file, cwd);
  if (typeof p.content !== "string") throw new SourceError("Informe content.");
  const eol = existsSync(path) ? load(path).eol : "\r\n";
  const size = save(path, p.content.replace(/\r\n/g, "\n"), eol);
  return `${path}: gravado em cp1252, ${eol === "\r\n" ? "CRLF" : "LF"} (${size} bytes).`;
}
