// Tipos de session.js, para os testes (src/editor.test.ts).
export type FileRef = { path: string; name: string; rel?: string }
export type Decoded = { text: string; encoding: 'cp1252' | 'utf-8'; bom: boolean; eol: '\r\n' | '\n'; mixedEol: boolean }
export type Opened =
  | { status: 'found'; file: FileRef; saved: Decoded; text: string }
  | { status: 'ambiguous'; matches: FileRef[]; text: string }
  | { status: 'missing'; text: string }
export type Outside = { kind: 'disk'; saved: Decoded } | { kind: 'revert'; saved: Decoded } | { kind: 'draft'; text: string } | { kind: 'lossy' } | { kind: 'retry' }
export declare const CHUNK: number
export declare function toBase64(bytes: Uint8Array): string
export declare function fromBase64(s: string): Uint8Array
export declare function start(options?: { request?: (name: string, input: object) => Promise<any>; mirrorMs?: number }): Promise<{
  identify(): Promise<Opened>
  choose(path: string): Promise<Opened>
  mirror(text: string | null, eol?: '\r\n' | '\n'): void
  save(text: string, eol: '\r\n' | '\n', opts?: { force?: boolean }): Promise<{ ok: boolean; lost: number; conflict?: boolean; message?: string; compiling?: boolean }>
  reload(): Promise<Decoded>
  onOutside(h: (o: Outside) => void): { dispose(): void }
  readAsCp1252(): Decoded | null
  readonly readOnly: boolean
  readonly file: FileRef | null
  readonly info: { connected: boolean; monitorOnly: boolean }
  readonly orca: { now: string; saved: string }
}>
