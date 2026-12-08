// Codificação dos fontes AdvPL/TLPP: Windows-1252 (cp1252), a que o AppServer da TOTVS espera.
// Sem dependências: roda no frame do editor e nos testes do worker (src/editor.test.ts).
//
// Garantia principal: decodificar e codificar de volta sem editar devolve os mesmos bytes, inclusive os 5
// bytes que o cp1252 não define (0x81, 0x8D, 0x8F, 0x90, 0x9D), que o TextDecoder mapeia para U+0081...

/** Caractere → byte, montado a partir do próprio TextDecoder para os dois lados baterem sempre. */
const TO_BYTE = new Map()
const FROM_BYTE = []
{
  const dec = new TextDecoder('windows-1252')
  for (let b = 0; b < 256; b++) {
    const ch = dec.decode(new Uint8Array([b]))
    FROM_BYTE.push(ch)
    TO_BYTE.set(ch.charCodeAt(0), b)
  }
}

/** O que vai para o arquivo no lugar de um caractere que o cp1252 não tem. */
export const REPLACEMENT = 0x3f // '?'

/** @param {number} code */
export function representable(code) {
  return TO_BYTE.has(code)
}

/**
 * Lê os bytes do arquivo. UTF-8 só quando tem BOM ou quando há bytes acima de 0x7F e todos formam UTF-8
 * válido (texto cp1252 com acento quase nunca é UTF-8 válido: "ção" em cp1252 é E7 E3 6F).
 * `force` = 'cp1252' pula a detecção (para quando a pessoa diz que o arquivo não é UTF-8).
 * @param {Uint8Array} bytes
 * @param {'cp1252' | null} [force]
 * @returns {{ text: string, encoding: 'cp1252' | 'utf-8', bom: boolean, eol: '\r\n' | '\n', mixedEol: boolean }}
 */
export function decode(bytes, force = null) {
  let encoding = 'cp1252'
  let bom = false
  let text
  if (force !== 'cp1252') {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      encoding = 'utf-8'
      bom = true
      text = new TextDecoder('utf-8').decode(bytes.subarray(3))
    } else if (bytes.some((b) => b > 0x7f)) {
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        encoding = 'utf-8'
      } catch {
        text = undefined
      }
    }
  }
  if (text === undefined) {
    // Em blocos: String.fromCharCode com muitos argumentos estoura a pilha.
    let s = ''
    for (let i = 0; i < bytes.length; i += 8192) {
      const end = Math.min(bytes.length, i + 8192)
      const part = new Array(end - i)
      for (let j = i; j < end; j++) part[j - i] = FROM_BYTE[bytes[j]]
      s += part.join('')
    }
    text = s
  }
  const { eol, mixed } = lineEnding(text)
  return { text: text.replace(/\r\n?/g, '\n'), encoding, bom, eol, mixedEol: mixed }
}

/**
 * O fim de linha que mais aparece. Arquivo sem quebra ou empatado fica com CRLF, o padrão dos fontes TOTVS.
 * @param {string} text
 */
export function lineEnding(text) {
  let crlf = 0
  let lf = 0
  let cr = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) {
        crlf++
        i++
      } else cr++
    } else if (c === 10) lf++
  }
  const eol = lf > crlf ? '\n' : '\r\n'
  return { eol, mixed: [crlf, lf, cr].filter((n) => n > 0).length > 1 }
}

/**
 * Grava em cp1252. `text` usa \n; cada quebra vira `eol`. Caractere sem equivalente vira "?" e entra em `lost`.
 * @param {string} text
 * @param {'\r\n' | '\n'} [eol]
 * @returns {{ bytes: Uint8Array, lost: number }}
 */
export function encode(text, eol = '\r\n') {
  const src = eol === '\n' ? text : text.replace(/\n/g, eol)
  const out = new Uint8Array(src.length)
  let n = 0
  let lost = 0
  for (let i = 0; i < src.length; i++) {
    const code = src.charCodeAt(i)
    const b = TO_BYTE.get(code)
    if (b !== undefined) out[n++] = b
    else {
      // Um par substituto (emoji etc.) é um caractere só: um "?" só.
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < src.length) {
        const next = src.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) i++
      }
      out[n++] = REPLACEMENT
      lost++
    }
  }
  return { bytes: n === out.length ? out : out.slice(0, n), lost }
}

/**
 * Posições (no texto com \n) dos caracteres que o cp1252 não tem, para marcar no editor.
 * @param {string} text
 * @param {number} [limit]
 * @returns {{ from: number, to: number, ch: string }[]}
 */
export function unrepresentable(text, limit = 500) {
  const found = []
  for (let i = 0; i < text.length && found.length < limit; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80 || TO_BYTE.has(code)) continue
    let to = i + 1
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) to = i + 2
    }
    found.push({ from: i, to, ch: text.slice(i, to) })
    i = to - 1
  }
  return found
}

/**
 * Chave do texto que o ORCA entrega ao editor: o arquivo lido como UTF-8, com U+FFFD no lugar de cada acento
 * cp1252. O ORCA não informa o caminho a um editor de plugin; com esta chave o worker acha o arquivo no disco
 * (src/files.ts tem a mesma função: mude as duas juntas).
 * `base` é quanto o texto ocupa em UTF-8 sem os U+FFFD e `k` quantos U+FFFD há: o arquivo tem entre base + k e
 * base + 3k bytes (mais um por linha, se o ORCA tiver trocado CRLF por LF). `h`: dois FNV-1a de 32 bits.
 * @param {string} text
 * @returns {{ n: number, k: number, base: number, lines: number, h: string }}
 */
export function textKey(text) {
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
    else if (c >= 0xd800 && c <= 0xdbff) base += 2 // metade de um par: 4 bytes no total
    else if (c >= 0xdc00 && c <= 0xdfff) base += 2
    else base += 3
  }
  return { n: text.length, k, base, lines, h: h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') }
}

/** O texto que o ORCA mostra para estes bytes (UTF-8 com U+FFFD onde não é UTF-8), como o Node lê. */
export function asOrcaReads(bytes) {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}
