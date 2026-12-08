// window.orca de mentira para o editor TDS (cp1252) fora do ORCA: dev/editor-preview.html e scripts/panel-smoke.mjs.
// Como o ORCA de verdade: o documento é o texto do arquivo lido como UTF-8 (acento cp1252 vira U+FFFD), e quem lê
// e grava os bytes é o worker (aqui, os handlers `tds.editor.*` abaixo, sobre um arquivo de dev/fixtures).
// Parâmetros: file (padrão MATA010X.prw), utf8=1 (o arquivo regravado em UTF-8), found=0 (fora dos workspaces) ou
// found=2 (dois arquivos iguais), conflict=1 (o disco mudou antes de salvar), theme=light, connected=0, readonly=1.
// window.__flush() faz o que o Ctrl+S do ORCA faz (pede `editor.flush`). O que foi gravado fica em
// document.body.dataset.saved (hex) e "a aba do ORCA está não salva" em document.body.dataset.orcaDirty.
;(() => {
  const q = new URLSearchParams(location.search)
  document.documentElement.classList.add(q.get('theme') === 'light' ? 'light' : 'dark')
  const file = q.get('file') || 'MATA010X.prw'
  const handlers = {}
  const pluginHandlers = {}
  const emit = (map, name, payload) => Promise.all((map[name] || []).map((h) => h(payload)))
  const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('')
  const b64 = (u8) => btoa(String.fromCharCode(...u8))
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
  const fp = (u8) => {
    let h = 0x811c9dc5
    for (const b of u8) h = Math.imul(h ^ b, 0x01000193) >>> 0
    return `${u8.length.toString(16)}-${h.toString(16)}`
  }

  let disk = null
  const ready = fetch(`./fixtures/${file}`)
    .then((r) => r.arrayBuffer())
    .then((b) => {
      disk = new Uint8Array(b)
      if (q.get('utf8') === '1') disk = new TextEncoder().encode(new TextDecoder('windows-1252').decode(disk))
      orcaSaved = new TextDecoder('utf-8').decode(disk)
      orcaText = orcaSaved
    })
  let orcaSaved = ''
  let orcaText = ''
  const version = 1
  const doc = () => ready.then(() => ({ version, readOnly: q.get('readonly') === '1', content: { kind: 'text', text: orcaText } }))
  const markDirty = () => (document.body.dataset.orcaDirty = orcaText === orcaSaved ? '0' : '1')

  const connected = q.get('connected') !== '0'
  const found = q.get('found') ?? '1'
  const path = `/ws/src/${file}`
  const ref = { path, name: file, rel: `projeto/src/${file}` }
  let upload = []
  let conflictOnce = q.get('conflict') === '1'
  const requests = {
    'tds.editor.open': () =>
      found === '0'
        ? { path: null, name: null, rel: null, connected, monitorOnly: false, mirror: false, matches: [] }
        : found === '2'
          ? { path: null, name: null, rel: null, connected, monitorOnly: false, mirror: false, matches: [ref, { path: `/ws2/src/${file}`, name: file, rel: `projeto-wt/src/${file}` }] }
          : { ...ref, connected, monitorOnly: false, mirror: false, matches: [ref] },
    'tds.editor.use': ({ path: p }) => ({ ...ref, path: p, connected, monitorOnly: false }),
    'tds.editor.read': ({ offset }) => {
      const end = Math.min(disk.length, offset + 40 * 1024)
      return { ok: true, size: disk.length, fp: fp(disk), data: b64(disk.subarray(offset, end)), done: end >= disk.length }
    },
    'tds.editor.stat': () => ({ fp: fp(disk) }),
    'tds.editor.mirror': () => ({ ok: true }),
    'tds.editor.write': ({ offset, data, size, base, last, force }) => {
      if (offset === 0) upload = []
      upload.push(...unb64(data))
      if (!last) return { ok: true }
      if (conflictOnce && !force) {
        conflictOnce = false
        return { ok: false, conflict: true, message: `${file} mudou no disco depois que foi aberto (git, agente ou outro editor). Recarregue ou grave o seu por cima.` }
      }
      if (upload.length !== size || (!force && base !== fp(disk))) return { ok: false, conflict: true, message: 'conflito' }
      disk = Uint8Array.from(upload)
      document.body.dataset.saved = hex(disk)
      return { ok: true, fp: fp(disk), compiling: false }
    },
    'tds.editor.focus': () => ({ ok: true }),
    'tds.editor.compile': () => {
      if (!connected) return { ok: false, message: 'Sem conexão: conecte-se a um ambiente no painel TDS Protheus.' }
      setTimeout(() => emit(pluginHandlers, 'tds.editor.compiling', {}), 10)
      setTimeout(
        () =>
          emit(pluginHandlers, 'tds.editor.compiled', {
            result: {
              ok: false,
              errors: 1,
              warnings: 1,
              files: [],
              diagnostics: [
                { file: path, line: 19, column: 3, severity: 'error', message: 'Variable lOk is not declared (cNumPed?)' },
                { file: path, line: 13, column: 2, severity: 'warning', message: 'Variable aArea assigned but not used' }
              ]
            }
          }),
        400
      )
      return { ok: true }
    }
  }

  window.__flush = () => emit(handlers, 'editor.flush', undefined)

  window.orca = {
    api: { major: 1, minor: 9 },
    locale: 'pt-BR',
    on(name, h) {
      ;(handlers[name] ||= []).push(h)
      return { dispose() {} }
    },
    host: {
      async call(method) {
        if (method === 'editor.readTypography') {
          return { fontFamily: 'monospace', cssFontFamily: 'ui-monospace, "Cascadia Code", "DejaVu Sans Mono", monospace', fontSize: 13, fontWeight: 'normal', lineHeight: 0, fontLigatures: false, wordWrap: 'off', minimap: false }
        }
        throw Object.assign(new Error(`mock: ${method}`), { code: 'unknown_method' })
      }
    },
    plugin: {
      async request(name, input) {
        await ready
        const h = requests[name]
        if (!h) throw Object.assign(new Error(`mock: ${name}`), { code: 'unknown_method' })
        return h(input)
      },
      on(name, h) {
        ;(pluginHandlers[name] ||= []).push(h)
        return { dispose() {} }
      }
    },
    settings: { get: async () => null, set: async () => undefined, onDidChange: () => ({ dispose() {} }) },
    storage: { get: async () => null, set: async () => undefined },
    document: {
      get: doc,
      onDidChange(h) {
        doc().then(h)
        return { dispose() {} }
      },
      async applyEdit(edit) {
        if (q.get('readonly') === '1') throw Object.assign(new Error('read-only'), { code: 'not_permitted' })
        orcaText = edit.content.text
        markDirty()
        return null
      }
    }
  }
})()
