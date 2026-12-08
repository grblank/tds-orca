// Arquivos da máquina para o painel: o ORCA não tem diálogo de abrir arquivo nem explorer com menu de contexto,
// então o worker (que roda com o acesso da pessoa) lista pastas e o painel desenha o seletor.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

export type ListMode = 'folders' | 'patches' | 'ini' | 'sources'
export type Entry = { name: string; path: string; kind: 'dir' | 'file'; size?: number; mtime?: number }
export type Place = { label: string; path: string; icon: 'folder' | 'download' | 'code' | 'star' }
/** `includes`: quantos .ch/.th há na própria pasta (ajuda a reconhecer a pasta de includes). */
export type Listing = { path: string; parent: string | null; entries: Entry[]; truncated: boolean; includes: number }

export const ADVPL_SOURCE = /\.(prw|prx|prg|ppx|ppp|tlpp|apw|aph|ahu|apl|4gl|per)$/i
const MATCH: Record<ListMode, (name: string) => boolean> = {
  folders: () => false,
  patches: (n) => /\.(ptm|upd|pak|zip)$/i.test(n),
  ini: (n) => /\.ini$/i.test(n),
  sources: (n) => ADVPL_SOURCE.test(n) || /\.(ch|th)$/i.test(n)
}
const SKIP_DIR = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information'])
const MAX = 1500

export function expandHome(p: string): string {
  return p === '~' ? homedir() : p.startsWith('~/') || p.startsWith('~\\') ? join(homedir(), p.slice(2)) : p
}

/** Pastas do usuário pelo XDG (Downloads pode ser "Transferências" num Ubuntu em português). */
export function userDir(kind: 'DOWNLOAD' | 'DESKTOP' | 'DOCUMENTS'): string | null {
  const home = homedir()
  try {
    const conf = readFileSync(join(home, '.config', 'user-dirs.dirs'), 'utf8')
    const m = new RegExp(`^XDG_${kind}_DIR="([^"]+)"`, 'm').exec(conf)
    if (m) {
      const p = m[1].replace('$HOME', home)
      if (existsSync(p)) return p
    }
  } catch {
    /* sem XDG: tenta os nomes comuns */
  }
  const guess = { DOWNLOAD: ['Downloads', 'Transferências'], DESKTOP: ['Desktop', 'Área de Trabalho', 'Área de trabalho'], DOCUMENTS: ['Documents', 'Documentos'] }[kind]
  for (const g of guess) if (existsSync(join(home, g))) return join(home, g)
  return null
}

export function places(mode: ListMode, cwd: string | null, recent: string[]): Place[] {
  const out: Place[] = []
  const add = (label: string, path: string | null, icon: Place['icon']) => {
    if (path && existsSync(path) && !out.some((p) => p.path === path)) out.push({ label, path, icon })
  }
  if (cwd) add(`Workspace (${basename(cwd)})`, cwd, 'code')
  for (const r of recent.slice(0, 4)) add(basename(r) || r, r, 'star')
  if (mode === 'patches' || mode === 'ini') add('Downloads', userDir('DOWNLOAD'), 'download')
  add('Pasta pessoal', homedir(), 'folder')
  add('Documentos', userDir('DOCUMENTS'), 'folder')
  add('Área de trabalho', userDir('DESKTOP'), 'folder')
  if (process.platform === 'win32') for (const d of ['C:\\', 'D:\\']) add(d, d, 'folder')
  else add('/', '/', 'folder')
  return out
}

export function defaultDir(mode: ListMode, cwd: string | null, recent: string[]): string {
  if (recent[0] && existsSync(recent[0])) return recent[0]
  if ((mode === 'sources' || mode === 'folders') && cwd) return cwd
  if (mode === 'patches') return userDir('DOWNLOAD') ?? homedir()
  return cwd ?? homedir()
}

/** Pastas primeiro; arquivos que servem ao modo (pacotes e .ini do mais novo ao mais velho). */
export async function list(dir: string, mode: ListMode): Promise<Listing> {
  const path = resolve(expandHome(dir))
  const items = await readdir(path, { withFileTypes: true })
  const dirs: Entry[] = []
  const files: Entry[] = []
  let includes = 0
  for (const it of items) {
    if (/\.(ch|th)$/i.test(it.name)) includes++
    if (it.name.startsWith('.') || SKIP_DIR.has(it.name)) continue
    const full = join(path, it.name)
    let isDir = it.isDirectory()
    if (it.isSymbolicLink()) isDir = await stat(full).then((s) => s.isDirectory()).catch(() => false)
    if (isDir) dirs.push({ name: it.name, path: full, kind: 'dir' })
    else if (MATCH[mode](it.name)) files.push({ name: it.name, path: full, kind: 'file' })
  }
  const byName = (a: Entry, b: Entry) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base', numeric: true })
  dirs.sort(byName)
  if (mode === 'patches' || mode === 'ini') {
    await Promise.all(
      files.slice(0, MAX).map(async (f) => {
        const s = await stat(f.path).catch(() => null)
        if (s) Object.assign(f, { size: s.size, mtime: s.mtimeMs })
      })
    )
    files.sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
  } else files.sort(byName)
  const all = [...dirs, ...files]
  const up = dirname(path)
  return { path, parent: up === path ? null : up, entries: all.slice(0, MAX), truncated: all.length > MAX, includes }
}

/** Fontes AdvPL/TLPP alterados ou novos no git (o "compilar editores abertos" do TDS, só que melhor). */
export async function gitChanged(cwd: string): Promise<string[]> {
  const git = (args: string[]) =>
    new Promise<string | null>((done) =>
      execFile('git', ['-C', cwd, ...args], { maxBuffer: 16 << 20 }, (err, out) => done(err ? null : out))
    )
  const top = (await git(['rev-parse', '--show-toplevel']))?.trim()
  const out = top ? await git(['status', '--porcelain=v1', '-z', '--untracked-files=all']) : null
  if (!top || out === null) return []
  const parts = out.split('\0')
  const files: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]
    if (rec.length < 4) continue
    const x = rec[0]
    const y = rec[1]
    const file = rec.slice(3)
    if (x === 'R' || x === 'C') i++ // o caminho antigo vem no registro seguinte
    if (x === 'D' || y === 'D' || !ADVPL_SOURCE.test(file)) continue
    files.push(join(top, file))
  }
  return [...new Set(files)]
}

/** Procura fontes AdvPL/TLPP (e .ch) pelo nome dentro do workspace: a busca do painel. */
export async function search(root: string, query: string, limit = 200): Promise<{ files: Entry[]; truncated: boolean }> {
  const q = query.trim().toLowerCase()
  const files: Entry[] = []
  if (!q) return { files, truncated: false }
  const queue = [resolve(root)]
  let visited = 0
  while (queue.length && files.length < limit && visited < 50_000) {
    const dir = queue.shift()!
    const items = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const it of items) {
      visited++
      if (it.name.startsWith('.') || SKIP_DIR.has(it.name)) continue
      const full = join(dir, it.name)
      if (it.isDirectory()) queue.push(full)
      else if (MATCH.sources(it.name) && it.name.toLowerCase().includes(q)) {
        files.push({ name: it.name, path: full, kind: 'file' })
        if (files.length >= limit) break
      }
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base', numeric: true }))
  return { files, truncated: files.length >= limit || visited >= 50_000 }
}

/** Tamanho e data de arquivos escolhidos (lista de pacotes). */
export async function statAll(paths: string[]): Promise<{ path: string; exists: boolean; size?: number; mtime?: number }[]> {
  return Promise.all(
    paths.map(async (p) => {
      const s = await stat(p).catch(() => null)
      return s ? { path: p, exists: true, size: s.size, mtime: s.mtimeMs } : { path: p, exists: false }
    })
  )
}

/** Extensões que abrem no editor TDS (cp1252): fontes e includes. Igual a `customEditors` do manifesto. */
export const CP1252_FILE = /\.(prw|prx|prg|ppx|ppp|tlpp|apw|aph|ahu|apl|ch|th)$/i

/** Impressão digital de um conteúdo (FNV-1a de 32 bits + tamanho): é como o worker sabe se o disco mudou. */
export function fingerprint(bytes: Uint8Array): string {
  let h = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `${bytes.length.toString(16)}-${h.toString(16).padStart(8, '0')}`
}

export async function fingerprintFile(path: string): Promise<string | null> {
  try {
    return fingerprint(await readFile(path))
  } catch {
    return null
  }
}

export type TextKey = { n: number; k: number; base: number; lines: number; h: string }

/**
 * A mesma chave de web/editor/cp1252.js (textKey): mude as duas juntas. É do texto que o ORCA entrega ao editor
 * (o arquivo lido como UTF-8, com U+FFFD no lugar de cada acento cp1252); o ORCA não informa o caminho.
 */
export function textKey(text: string): TextKey {
  let h1 = 0x811c9dc5
  let h2 = 0x050c5d1f
  let k = 0
  let base = 0
  let lines = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ c, 0x01000193) >>> 0
    h2 = (h2 ^ (h2 >>> 15)) >>> 0
    if (c === 0xfffd) k++
    else if (c < 0x80) {
      base++
      if (c === 10) lines++
    } else if (c < 0x800) base += 2
    else if (c >= 0xd800 && c <= 0xdbff) base += 2
    else if (c >= 0xdc00 && c <= 0xdfff) base += 2
    else base += 3
  }
  return { n: text.length, k, base, lines, h: h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') }
}

export const keyId = (k: TextKey): string => `${k.n}:${k.k}:${k.base}:${k.h}`

/** Chaves com que o ORCA pode ter entregue estes bytes: como estão, sem BOM e com CRLF trocado por LF. */
export function orcaKeys(bytes: Uint8Array): string[] {
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
  const out = new Set([keyId(textKey(raw))])
  if (raw.startsWith('\uFEFF')) out.add(keyId(textKey(raw.slice(1))))
  if (raw.includes('\r')) out.add(keyId(textKey(raw.replace(/\r\n?/g, '\n'))))
  return [...out]
}

/**
 * Arquivos dos workspaces cujo texto, lido como o ORCA lê, tem esta chave. Filtra por extensão e tamanho (um
 * `stat`) e só lê os candidatos. Para no primeiro root com achados: o workspace em foco vem primeiro, e é de lá
 * que a pessoa abriu o arquivo (outras worktrees do mesmo repositório têm cópias iguais).
 */
export async function findByText(roots: string[], key: TextKey, limit = 5): Promise<string[]> {
  const want = keyId(key)
  const min = key.base + key.k
  const max = key.base + 3 * key.k + key.lines + 3
  const found = new Set<string>()
  let visited = 0
  for (const root of roots) {
    const queue = [resolve(root)]
    while (queue.length && visited < 200_000 && found.size < limit) {
      const dir = queue.shift()!
      const items = await readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const it of items) {
        visited++
        if (it.name.startsWith('.') || SKIP_DIR.has(it.name)) continue
        const full = join(dir, it.name)
        if (it.isDirectory()) queue.push(full)
        else if (it.isFile() && CP1252_FILE.test(it.name)) {
          const s = await stat(full).catch(() => null)
          if (!s || s.size < min || s.size > max) continue
          const bytes = await readFile(full).catch(() => null)
          if (bytes && orcaKeys(bytes).includes(want)) found.add(full)
          if (found.size >= limit) break
        }
      }
    }
    if (found.size) break
  }
  return [...found]
}

/** Bytes acima de 0x7F que não formam UTF-8 válido: o arquivo é cp1252 (com acentos). */
export function looksCp1252(bytes: Uint8Array): boolean {
  if (!bytes.some((b) => b > 0x7f)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return false
  } catch {
    return true
  }
}

/** Ferramentas de agentes que gravam arquivo em UTF-8 (Claude Code, Codex, Gemini, OpenCode...). */
const AGENT_WRITE_TOOL = /(^|[_.\s-])(edit|multiedit|write|write_file|create_file|replace|apply_patch|patch|str_replace\w*)$/i
const PATH_KEYS = ['file_path', 'filePath', 'path', 'target_file', 'file', 'notebook_path']

/**
 * Fontes AdvPL/TLPP que uma chamada de ferramenta de agente vai gravar, e o texto novo que ela leva.
 * Os caminhos vêm crus (relativos à pasta do agente quando não absolutos).
 */
export function agentWrites(tool: string, input: unknown): { files: string[]; text: string[] } | null {
  if (!AGENT_WRITE_TOOL.test(tool) || /tds_source_/i.test(tool)) return null
  const files: string[] = []
  const text: string[] = []
  const walk = (v: unknown, key?: string) => {
    if (typeof v === 'string') {
      if (key && PATH_KEYS.includes(key)) files.push(v)
      else {
        text.push(v)
        // apply_patch (Codex): "*** Update File: caminho" / "*** Add File: caminho"
        for (const m of v.matchAll(/^\*\*\* (?:Update|Add) File: (.+)$/gm)) files.push(m[1].trim())
      }
    } else if (Array.isArray(v)) v.forEach((x) => walk(x))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k)
  }
  walk(input)
  const sources = [...new Set(files.filter((f) => CP1252_FILE.test(f)))]
  return sources.length ? { files: sources, text } : null
}
