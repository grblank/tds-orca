// Tipos de cp1252.js, para os testes do worker importarem o mesmo código que roda no editor.
export declare const REPLACEMENT: number
export declare function representable(code: number): boolean
export declare function decode(bytes: Uint8Array, force?: 'cp1252' | null): { text: string; encoding: 'cp1252' | 'utf-8'; bom: boolean; eol: '\r\n' | '\n'; mixedEol: boolean }
export declare function lineEnding(text: string): { eol: '\r\n' | '\n'; mixed: boolean }
export declare function encode(text: string, eol?: '\r\n' | '\n'): { bytes: Uint8Array; lost: number }
export declare function unrepresentable(text: string, limit?: number): { from: number; to: number; ch: string }[]
export type TextKey = { n: number; k: number; base: number; lines: number; h: string }
export declare function textKey(text: string): TextKey
export declare function asOrcaReads(bytes: Uint8Array): string
