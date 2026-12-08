// A única parte do editor que fala com o ORCA e com o worker sobre o arquivo.
//
// O ORCA (1.4.x) entrega a um editor de plugin só o texto do arquivo, lido como UTF-8 (cada acento cp1252
// chega como U+FFFD), e só grava UTF-8: num arquivo que não é UTF-8 ele pergunta "Save as UTF-8?". O modo
// "bytes" ele só oferece para arquivos binários. Por isso:
// - o worker acha o arquivo no disco pela chave do texto (cp1252.js: textKey) e é ele que lê e grava os bytes;
// - o documento do ORCA vira espelho: com alterações, recebe o texto de verdade (a aba fica "não salva" e o ORCA
//   avisa ao fechar); sem alterações, volta exatamente ao que o ORCA leu do disco;
// - no Ctrl+S o ORCA pede `editor.flush`: o espelho volta ao que o ORCA leu (para ele, nada a gravar) e o worker
//   grava os bytes cp1252. O ORCA vê o arquivo mudar no disco e relê.
// Testado em Node com o mockEditorHost do ORCA e o worker de verdade (src/editor.test.ts).
import { asOrcaReads, decode, encode, textKey } from './cp1252.js'

/** O canal frame → worker aceita ~65 KB por mensagem: 40 KB em base64 dão ~54 KB. */
export const CHUNK = 40 * 1024

/** @param {Uint8Array} bytes */
export function toBase64(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)))
  return btoa(s)
}

/** @param {string} s */
export function fromBase64(s) {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const lf = (s) => s.replace(/\r\n?/g, '\n')

/**
 * @typedef {{ path: string, name: string, rel?: string }} FileRef
 * @typedef {{ text: string, encoding: 'cp1252' | 'utf-8', bom: boolean, eol: '\r\n' | '\n', mixedEol: boolean }} Decoded
 * @typedef {{ status: 'found', file: FileRef, saved: Decoded, text: string }
 *   | { status: 'ambiguous', matches: FileRef[], text: string }
 *   | { status: 'missing', text: string }} Opened
 * @typedef {{ kind: 'disk', saved: Decoded } | { kind: 'revert', saved: Decoded } | { kind: 'draft', text: string }
 *   | { kind: 'lossy' } | { kind: 'retry' }} Outside
 */

/**
 * @param {{ request?: (name: string, input: object) => Promise<any>, mirrorMs?: number }} [options]
 */
export async function start(options = {}) {
  const api = globalThis.orca?.document
  if (!api) throw new Error('Este arquivo só roda como editor do ORCA.')
  const request = options.request ?? ((name, input) => globalThis.orca.plugin.request(name, input, { timeoutMs: 60_000 }))
  const mirrorMs = options.mirrorMs ?? 300

  let doc = await api.get()
  const textOf = (d) => (d.content.kind === 'text' ? d.content.text : asOrcaReads(new Uint8Array(d.content.bytes)))

  const st = {
    /** @type {FileRef | null} */
    file: null,
    /** Impressão digital do disco quando lemos ou gravamos (o worker confere antes de gravar por cima). */
    fp: /** @type {string | null} */ (null),
    bytes: /** @type {Uint8Array | null} */ (null),
    /** O que o ORCA leu do disco: voltar o documento a isto deixa a aba "salva". */
    orcaSaved: textOf(doc),
    /** O que o documento do ORCA tem agora (com o espelho). */
    orcaNow: textOf(doc),
    /** Depois de gravar, o ORCA relê o disco e manda isto: não é mudança de fora. */
    expect: /** @type {string | undefined} */ (undefined),
    savedAt: 0,
    pending: /** @type {string | undefined} */ (undefined),
    timer: /** @type {any} */ (0),
    info: { connected: false, monitorOnly: false },
    /** @type {Set<(o: Outside) => void>} */
    listeners: new Set()
  }

  async function readAll() {
    const parts = []
    let fp = null
    for (let off = 0; ; ) {
      const r = await request('tds.editor.read', { offset: off })
      if (!r?.ok) throw new Error(r?.message ?? 'Não deu para ler o arquivo.')
      const part = fromBase64(r.data)
      parts.push(part)
      off += part.length
      fp = r.fp
      if (r.done || part.length === 0) break
    }
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let o = 0
    for (const p of parts) {
      bytes.set(p, o)
      o += p.length
    }
    return { bytes, fp }
  }

  /** @param {FileRef} file @param {boolean} mirror @returns {Promise<Opened>} */
  async function attach(file, mirror) {
    st.file = file
    const { bytes, fp } = await readAll()
    st.bytes = bytes
    st.fp = fp
    const saved = decode(bytes)
    if (mirror) {
      // O documento do ORCA é o espelho de alterações não salvas (o editor foi reaberto): elas continuam.
      st.orcaSaved = asOrcaReads(bytes)
      return { status: 'found', file, saved, text: lf(textOf(doc)) }
    }
    st.orcaSaved = textOf(doc)
    return { status: 'found', file, saved, text: saved.text }
  }

  /** Acha o arquivo deste documento no disco e lê os bytes. @returns {Promise<Opened>} */
  async function identify() {
    const text = textOf(doc)
    const r = await request('tds.editor.open', { key: textKey(text) })
    st.info = { connected: !!r?.connected, monitorOnly: !!r?.monitorOnly }
    if (r?.path) return attach({ path: r.path, name: r.name, rel: r.rel }, !!r.mirror)
    st.file = null
    const matches = r?.matches ?? []
    return matches.length > 1 ? { status: 'ambiguous', matches, text: lf(text) } : { status: 'missing', text: lf(text) }
  }

  /** A pessoa escolheu qual dos arquivos iguais está aberto. @param {string} path */
  async function choose(path) {
    const r = await request('tds.editor.use', { path })
    if (!r?.path) throw new Error(r?.message ?? 'Arquivo não encontrado.')
    return attach({ path: r.path, name: r.name, rel: r.rel }, false)
  }

  async function push() {
    clearTimeout(st.timer)
    // Logo depois de gravar, espera o ORCA reler o disco: um espelho antes disso faria o ORCA ver o arquivo
    // mudar com a aba "não salva" e mostrar o aviso de conflito.
    if (st.expect !== undefined && Date.now() - st.savedAt < 1500 && st.pending !== st.orcaSaved) {
      st.timer = setTimeout(() => void push(), 150)
      return
    }
    const next = st.pending
    st.pending = undefined
    if (next === undefined || next === st.orcaNow || doc.readOnly) return
    try {
      await api.applyEdit({ baseVersion: doc.version, content: { kind: 'text', text: next } })
      st.orcaNow = next
      // Se o editor for reaberto com este espelho, o worker sabe de que arquivo ele é.
      if (next !== st.orcaSaved && st.file) void request('tds.editor.mirror', { key: textKey(next) }).catch(() => undefined)
    } catch {
      // conflict: o ORCA mandou um documento novo (onDidChange cuida); too_large/not_permitted: fica sem espelho.
    }
  }

  /**
   * Com alterações, o texto (com \n; vai com o fim de linha do arquivo): o ORCA marca a aba como não salva.
   * `null`: sem alterações, o documento volta ao que o ORCA leu.
   * @param {string | null} text @param {'\r\n' | '\n'} [eol]
   */
  function mirror(text, eol = '\r\n') {
    st.pending = text === null ? st.orcaSaved : eol === '\n' ? text : text.replace(/\n/g, eol)
    clearTimeout(st.timer)
    st.timer = setTimeout(() => void push(), mirrorMs)
  }

  /**
   * Grava `text` (com \n) em cp1252 pelo worker. É o que o Ctrl+S faz (o ORCA pede `editor.flush`).
   * @param {string} text @param {'\r\n' | '\n'} eol @param {{ force?: boolean }} [opts]
   * @returns {Promise<{ ok: boolean, lost: number, conflict?: boolean, message?: string, compiling?: boolean }>}
   */
  async function save(text, eol, opts = {}) {
    const { bytes, lost } = encode(text, eol)
    if (!st.file) return { ok: false, lost, message: 'O TDS não sabe qual arquivo é este: não dá para gravar daqui.' }
    if (doc.readOnly) return { ok: false, lost, message: 'Arquivo somente leitura.' }
    // Primeiro o documento do ORCA volta ao que ele leu: para o ORCA não sobra nada a gravar, e o Ctrl+S dele
    // termina sem perguntar "Save as UTF-8?". Os bytes vão pelo worker.
    st.pending = st.orcaSaved
    await push()
    let r
    try {
      for (let off = 0; ; off += CHUNK) {
        const end = Math.min(bytes.length, off + CHUNK)
        const last = end >= bytes.length
        r = await request('tds.editor.write', { offset: off, data: toBase64(bytes.subarray(off, end)), size: bytes.length, base: st.fp, last, force: !!opts.force })
        if (!r?.ok || last) break
      }
    } catch (e) {
      r = { ok: false, message: String(e?.message ?? e) }
    }
    if (!r?.ok) {
      // Não gravou: a aba volta a ficar "não salva".
      mirror(text, eol)
      await push()
      return { ok: false, lost, conflict: !!r?.conflict, message: r?.message ?? 'Não deu para gravar o arquivo.' }
    }
    st.fp = r.fp
    st.bytes = bytes
    st.expect = asOrcaReads(bytes)
    st.savedAt = Date.now()
    return { ok: true, lost, compiling: !!r.compiling }
  }

  /** Relê do disco (a pessoa pediu, ou o arquivo mudou). */
  async function reload() {
    const { bytes, fp } = await readAll()
    st.bytes = bytes
    st.fp = fp
    return decode(bytes)
  }

  const emit = (o) => st.listeners.forEach((h) => h(o))

  /** O ORCA mandou um documento novo: releu o disco (nosso Ctrl+S ou mudança de fora) ou outra visão editou. */
  async function outside(text) {
    if (!st.file) return emit({ kind: 'retry' })
    if (st.expect !== undefined && lf(text) === lf(st.expect)) {
      st.expect = undefined
      st.orcaSaved = text
      return
    }
    const now = await request('tds.editor.stat', {}).catch(() => null)
    if (now?.fp && now.fp !== st.fp) {
      // Mudou no disco (git, agente, outro programa): o ORCA já releu.
      st.expect = undefined
      const saved = await reload().catch(() => null)
      st.orcaSaved = text
      if (saved) emit({ kind: 'disk', saved })
      return
    }
    if (st.expect !== undefined) {
      // O disco é o que acabamos de gravar: é o ORCA relendo.
      st.expect = undefined
      st.orcaSaved = text
      return
    }
    if (st.bytes && lf(text) === lf(asOrcaReads(st.bytes))) {
      // Igual ao disco: o ORCA descartou as alterações (Reverter, ou fechou sem salvar em outra aba).
      st.orcaSaved = text
      return emit({ kind: 'revert', saved: decode(st.bytes) })
    }
    // Outra visão do mesmo arquivo editou (outra aba com o editor TDS, ou Source).
    emit(text.includes('�') ? { kind: 'lossy' } : { kind: 'draft', text: lf(text) })
  }

  api.onDidChange((d) => {
    if (d.version === doc.version) return // o documento atual (o ORCA repete o primeiro)
    doc = d
    st.orcaNow = textOf(d)
    void outside(st.orcaNow)
  })

  return {
    identify,
    choose,
    mirror,
    save,
    reload,
    /** @param {(o: Outside) => void} h */
    onOutside(h) {
      st.listeners.add(h)
      return { dispose: () => st.listeners.delete(h) }
    },
    /** Relê os últimos bytes como cp1252 (o arquivo parecia UTF-8 mas não era). */
    readAsCp1252() {
      return st.bytes ? decode(st.bytes, 'cp1252') : null
    },
    get readOnly() {
      return doc.readOnly
    },
    get file() {
      return st.file
    },
    get info() {
      return st.info
    },
    /** Só para testes: o que o documento do ORCA tem agora e o que ele leu do disco. */
    get orca() {
      return { now: st.orcaNow, saved: st.orcaSaved }
    }
  }
}
