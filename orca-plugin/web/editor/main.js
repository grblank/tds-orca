// Editor "TDS (cp1252)": abre .prw, .tlpp, .ch... em cp1252 e grava de volta em cp1252.
// O editor de texto do ORCA lê tudo como UTF-8 (acentos viram �) e só grava UTF-8.
//
// Como o ORCA não informa o caminho nem entrega os bytes a um editor de plugin de arquivo de texto, quem lê e
// grava é o worker do plugin; session.js explica o espelho que mantém a aba "não salva" e o Ctrl+S do ORCA.
import {
  Annotation,
  Compartment,
  Decoration,
  EditorState,
  EditorView,
  HighlightStyle,
  StateEffect,
  StateField,
  ViewPlugin,
  WidgetType,
  bracketMatching,
  crosshairCursor,
  defaultKeymap,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSelectionMatches,
  highlightSpecialChars,
  history,
  historyKeymap,
  indentOnInput,
  indentUnit,
  indentWithTab,
  keymap,
  lineNumbers,
  rectangularSelection,
  search,
  searchKeymap,
  syntaxHighlighting,
  tags as t,
  Transaction
} from '../vendor/codemirror.js'
import { advpl } from './advpl.js'
import { unrepresentable } from './cp1252.js'
import { start } from './session.js'

const orca = window.orca
const $ = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props)
  for (const c of children) if (c != null && c !== false) e.append(c)
  return e
}

// ------------------------------------------------------------------ realce

const style = HighlightStyle.define([
  { tag: t.keyword, class: 'tk-keyword' },
  { tag: [t.atom, t.bool, t.null], class: 'tk-atom' },
  { tag: t.string, class: 'tk-string' },
  { tag: t.comment, class: 'tk-comment' },
  { tag: t.number, class: 'tk-number' },
  { tag: t.meta, class: 'tk-meta' },
  { tag: t.typeName, class: 'tk-type' },
  { tag: t.standard(t.variableName), class: 'tk-builtin' },
  { tag: t.function(t.variableName), class: 'tk-function' },
  { tag: t.variableName, class: 'tk-variable' },
  { tag: t.operator, class: 'tk-operator' }
])

// ------------------------------------------------------------------ caracteres fora do cp1252

const notCp1252 = Decoration.mark({ class: 'cm-not-cp1252', attributes: { title: 'Fora do cp1252: vai para o arquivo como "?"' } })
const badChars = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = this.build(view)
    }
    update(u) {
      if (u.docChanged || u.viewportChanged || u.transactions.some((tr) => tr.reconfigured)) this.decorations = this.build(u.view)
    }
    build(view) {
      // Sem o arquivo (fora do workspace, ou escolhendo entre iguais) o texto é a leitura do ORCA, com �: nada a marcar.
      if (mode !== 'found') return Decoration.none
      const out = []
      for (const { from, to } of view.visibleRanges) {
        for (const r of unrepresentable(view.state.doc.sliceString(from, to), 2000)) out.push(notCp1252.range(from + r.from, from + r.to))
      }
      return Decoration.set(out, true)
    }
  },
  { decorations: (v) => v.decorations }
)

// ------------------------------------------------------------------ erros da compilação na própria linha

const setDiagnostics = StateEffect.define()
class Lens extends WidgetType {
  constructor(text, severity) {
    super()
    this.text = text
    this.severity = severity
  }
  eq(o) {
    return o.text === this.text && o.severity === this.severity
  }
  toDOM() {
    return $('span', { className: `cm-lens ${this.severity}`, textContent: this.text, title: this.text })
  }
  ignoreEvent() {
    return true
  }
}
const diagnostics = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    let d = deco.map(tr.changes)
    for (const e of tr.effects) if (e.is(setDiagnostics)) d = buildDiagnostics(tr.state, e.value)
    return d
  },
  provide: (f) => EditorView.decorations.from(f)
})
function buildDiagnostics(state, list) {
  const byLine = new Map()
  for (const d of list) {
    if (!(d.line >= 1 && d.line <= state.doc.lines)) continue
    const cur = byLine.get(d.line)
    if (!cur || (cur.severity !== 'error' && d.severity === 'error')) byLine.set(d.line, { ...d, more: cur ? cur.more + 1 : 0 })
    else cur.more++
  }
  const ranges = []
  for (const [n, d] of byLine) {
    const line = state.doc.line(n)
    const sev = d.severity === 'error' ? 'error' : 'warning'
    ranges.push(Decoration.line({ class: `cm-diag-${sev}` }).range(line.from))
    ranges.push(Decoration.widget({ widget: new Lens(d.message + (d.more ? `  (+${d.more})` : ''), sev), side: 1 }).range(line.to))
  }
  return Decoration.set(ranges, true)
}

// ------------------------------------------------------------------ tela

const root = document.getElementById('editor-root')
const banner = $('div', { className: 'banner', hidden: true })
const host = $('div', { className: 'host' })
const bar = $('div', { className: 'statusbar' })
const toastBox = $('div', { className: 'toasts' })
root.append(banner, host, bar, toastBox)

function toast(text, tone = 'info', ms = 5000) {
  const el = $('div', { className: `toast ${tone}`, textContent: text, role: 'status' })
  toastBox.append(el)
  setTimeout(() => el.remove(), ms)
}

const b = await start()

/** loading → found (achou e leu o arquivo), ambiguous (vários iguais: a pessoa escolhe), missing ou error. */
let mode = 'loading'
/** @type {{ path: string, name: string, rel?: string }[]} */
let matches = []
/** Como o arquivo está no disco. */
let fmt = { encoding: 'cp1252', eol: '\r\n', bom: false, mixedEol: false }
/** Era UTF-8 e foi convertido (botão ou edição): o próximo Ctrl+S grava em cp1252 mesmo sem outra alteração. */
let converted = false
/** O texto como está no disco (Text do CodeMirror: comparar com o atual é barato). */
let savedDoc = null
let dirty = false
/** O arquivo mudou no disco com alterações aqui: a pessoa escolhe. `force`: o próximo Ctrl+S grava por cima. */
let diskConflict = null
let force = false
/** A última gravação falhou (sem ser conflito). */
let failMessage = null
const info = { compiling: false, result: null, lost: 0 }
const remote = Annotation.define()
const readOnly = new Compartment()
const wrap = new Compartment()
const tabs = new Compartment()

/** Tab (o padrão TOTVS), a não ser que o arquivo já use espaços: aí a menor indentação usada. */
function guessIndent(text) {
  let tab = 0
  let sp = 0
  let width = 8
  for (const l of text.split('\n', 3000)) {
    if (l.startsWith('\t')) tab++
    else {
      const m = /^ {2,8}(?=\S)/.exec(l)
      if (m) {
        sp++
        width = Math.min(width, m[0].length)
      }
    }
  }
  return sp > tab * 2 ? ' '.repeat(width) : '\t'
}

const editable = () => mode === 'found' && !b.readOnly

const view = new EditorView({
  parent: host,
  state: EditorState.create({
    doc: '',
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      EditorState.tabSize.of(4),
      tabs.of(indentUnit.of('\t')),
      indentOnInput(),
      syntaxHighlighting(style),
      bracketMatching(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      advpl,
      badChars,
      diagnostics,
      readOnly.of(EditorState.readOnly.of(true)),
      wrap.of([]),
      keymap.of([
        // O ORCA recebe o Ctrl+S e pede `editor.flush` (é lá que se grava); saveSoon é a rede se ele não pedir.
        { key: 'Mod-s', run: () => (saveSoon(), true), preventDefault: true },
        { key: 'Mod-F9', run: () => (void compileNow(), true), preventDefault: true },
        ...searchKeymap,
        ...historyKeymap,
        ...defaultKeymap,
        indentWithTab
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !u.transactions.some((tr) => tr.annotation(remote))) edited()
        if (u.docChanged || u.selectionSet) renderBar()
      })
    ]
  })
})

/** Troca o texto sem virar edição da pessoa: abriu, recarregou ou o arquivo mudou fora. */
function setText(next, undoable = false) {
  const cur = view.state.doc.toString()
  if (cur === next) return
  let a = 0
  const max = Math.min(cur.length, next.length)
  while (a < max && cur.charCodeAt(a) === next.charCodeAt(a)) a++
  let z = 0
  while (z < max - a && cur.charCodeAt(cur.length - 1 - z) === next.charCodeAt(next.length - 1 - z)) z++
  view.dispatch({
    changes: { from: a, to: cur.length - z, insert: next.slice(a, next.length - z) },
    annotations: [remote.of(true), ...(undoable ? [] : [Transaction.addToHistory.of(false)])]
  })
}

let dirtyTimer = 0
function edited() {
  if (fmt.encoding === 'utf-8' && !converted) {
    // Toda gravação sai em cp1252: um arquivo UTF-8 editado aqui passa a ser cp1252.
    converted = true
    renderBanner()
  }
  scheduleScan()
  clearTimeout(dirtyTimer)
  dirtyTimer = setTimeout(syncDirty, 120)
}

/** Recalcula "não salvo" e espelha no documento do ORCA (a aba dele fica marcada e ele avisa ao fechar). */
function syncDirty() {
  clearTimeout(dirtyTimer)
  if (mode !== 'found') return
  const was = dirty
  dirty = converted || !savedDoc || !view.state.doc.eq(savedDoc)
  b.mirror(dirty ? view.state.doc.toString() : null, fmt.eol)
  if (was !== dirty) renderBar()
}

function configure() {
  view.dispatch({
    effects: [readOnly.reconfigure(EditorState.readOnly.of(!editable())), tabs.reconfigure(indentUnit.of(guessIndent(view.state.doc.sliceString(0, 200_000))))]
  })
}

/** Mostra o que session.identify/choose achou. */
function show(opened) {
  mode = opened.status
  matches = opened.matches ?? []
  failMessage = null
  diskConflict = null
  force = false
  converted = false
  if (opened.status === 'found') {
    fmt = { encoding: opened.saved.encoding, eol: opened.saved.eol, bom: opened.saved.bom, mixedEol: opened.saved.mixedEol }
    setText(opened.saved.text)
    savedDoc = view.state.doc
    // Reaberto com alterações não salvas (o documento do ORCA era o espelho delas): continuam aqui.
    if (opened.text !== opened.saved.text) setText(opened.text)
  } else {
    setText(opened.text)
    savedDoc = view.state.doc
  }
  configure()
  syncDirty()
  renderBanner()
  scheduleScan()
  renderBar()
}

/** O disco é a versão boa (recarregou, ou mudou fora sem alterações aqui). */
function adopt(saved) {
  fmt = { encoding: saved.encoding, eol: saved.eol, bom: saved.bom, mixedEol: saved.mixedEol }
  converted = false
  force = false
  diskConflict = null
  failMessage = null
  setText(saved.text, true)
  savedDoc = view.state.doc
  syncDirty()
  renderBanner()
  scheduleScan()
  renderBar()
}

async function open() {
  mode = 'loading'
  renderBanner()
  try {
    show(await b.identify())
  } catch (e) {
    mode = 'error'
    failMessage = String(e?.message ?? e)
    configure()
    renderBanner()
    renderBar()
  }
}

b.onOutside((o) => {
  if (o.kind === 'retry') return void open()
  if (o.kind === 'disk') {
    if (dirty) {
      diskConflict = { saved: o.saved }
      renderBanner()
    } else adopt(o.saved)
  } else if (o.kind === 'revert') {
    // O ORCA voltou a aba ao que está no disco. Com alterações aqui, elas ficam (e a aba volta a "não salva").
    if (dirty) syncDirty()
    else adopt(o.saved)
  } else if (o.kind === 'draft') {
    setText(o.text, true)
    syncDirty()
    scheduleScan()
    renderBar()
  } else if (o.kind === 'lossy') {
    toast('O arquivo foi alterado na visão Source, que lê cp1252 errado: essas alterações não vieram para cá.', 'warn', 8000)
  }
})

// ------------------------------------------------------------------ salvar (Ctrl+S)

let flushAt = 0
let saving = null

// O ORCA pede as alterações pendentes antes de salvar (Ctrl+S, menu, fechar com "Salvar"): é aqui que se grava.
orca.on('editor.flush', () => {
  flushAt = Date.now()
  return saveNow()
})

/** Ctrl+S dentro do editor: o ORCA recebe o atalho e pede `editor.flush`. Se não pedir, grava direto. */
function saveSoon() {
  const at = Date.now()
  setTimeout(() => {
    if (flushAt < at) void saveNow()
  }, 600)
}

function saveNow() {
  saving ??= doSave().finally(() => (saving = null))
  return saving
}

async function doSave() {
  if (mode !== 'found' || b.readOnly) return
  dirty = converted || !view.state.doc.eq(savedDoc)
  if (!dirty) return
  const doc = view.state.doc
  const r = await b.save(doc.toString(), fmt.eol, { force })
  if (r.ok) {
    converted = false
    force = false
    diskConflict = null
    failMessage = null
    fmt = { ...fmt, encoding: 'cp1252', bom: false, mixedEol: false }
    savedDoc = doc
    if (r.lost) {
      // O disco ficou com "?" no lugar deles: a tela mostra o que foi gravado (Ctrl+Z traz de volta).
      const changes = unrepresentable(doc.toString(), 100_000).map((u) => ({ from: u.from, to: u.to, insert: '?' }))
      if (view.state.doc === doc) {
        view.dispatch({ changes, annotations: remote.of(true) })
        savedDoc = view.state.doc
      }
      toast(`${r.lost} ${r.lost === 1 ? 'caractere fora do cp1252 foi gravado' : 'caracteres fora do cp1252 foram gravados'} como "?".`, 'warn', 7000)
    }
    if (r.compiling) info.compiling = true
    syncDirty()
  } else if (r.conflict) diskConflict = { message: r.message }
  else failMessage = r.message
  renderBanner()
  scheduleScan()
  renderBar()
}

// ------------------------------------------------------------------ avisos no topo

function bannerOf(msg, ...buttons) {
  banner.hidden = false
  banner.replaceChildren($('span', { className: 'msg' }, ...msg), ...buttons)
}
const btn = (textContent, onclick, primary = false, title = '') => $('button', { className: primary ? 'btn primary' : 'btn', textContent, onclick, title })

function renderBanner() {
  banner.replaceChildren()
  banner.hidden = true
  if (mode === 'error') {
    return bannerOf([$('b', { textContent: 'Não deu para abrir. ' }), failMessage ?? ''], btn('Tentar de novo', () => void open(), true))
  }
  if (mode === 'missing') {
    return bannerOf(
      [
        $('b', { textContent: 'O TDS não achou este arquivo nos workspaces abertos no ORCA. ' }),
        'Sem saber qual é, não dá para ler e gravar em cp1252: o texto aparece como o ORCA leu, só para leitura. Abra a pasta do arquivo como workspace.'
      ],
      btn('Procurar de novo', () => void open(), true)
    )
  }
  if (mode === 'ambiguous') {
    return bannerOf(
      [$('b', { textContent: `Este conteúdo está em ${matches.length} arquivos. ` }), 'Qual deles você abriu?'],
      ...matches.map((m) =>
        btn(m.rel ?? m.path, async () => {
          try {
            show(await b.choose(m.path))
          } catch (e) {
            toast(String(e?.message ?? e), 'danger')
          }
        }, false, m.path)
      )
    )
  }
  if (diskConflict) {
    return bannerOf(
      [$('b', { textContent: 'O arquivo mudou no disco ' }), '(git, agente ou outro editor) e há alterações aqui.'],
      btn('Recarregar do disco', async () => {
        try {
          adopt(diskConflict?.saved ?? (await b.reload()))
        } catch (e) {
          toast(String(e?.message ?? e), 'danger')
        }
      }, true, 'Descarta as alterações daqui e mostra o arquivo como está no disco.'),
      btn('Manter as minhas', () => {
        force = true
        diskConflict = null
        renderBanner()
        toast('No próximo Ctrl+S, o texto daqui grava por cima do que está no disco.', 'info', 6000)
      })
    )
  }
  if (failMessage) {
    return bannerOf([$('b', { textContent: 'Não gravou: ' }), failMessage], btn('Fechar', () => ((failMessage = null), renderBanner())))
  }
  if (converted && fmt.encoding === 'utf-8') {
    return bannerOf([$('b', { textContent: 'Convertido de UTF-8. ' }), 'Ao salvar (Ctrl+S), o arquivo vai em cp1252.'])
  }
  if (mode === 'found' && fmt.encoding === 'utf-8') {
    return bannerOf(
      [$('b', { textContent: 'Arquivo em UTF-8. ' }), 'O AppServer espera cp1252: se você editar, o arquivo é gravado em cp1252.'],
      $('button', {
        className: 'btn primary',
        textContent: 'Converter para cp1252',
        title: 'Marca o arquivo como alterado, já em cp1252. Salve com Ctrl+S.',
        disabled: !editable(),
        onclick: () => {
          converted = true
          syncDirty()
          renderBanner()
          renderBar()
          toast('Convertido. Salve (Ctrl+S) para gravar em cp1252.', 'ok')
        }
      }),
      btn('Na verdade é cp1252', () => {
        const d = b.readAsCp1252()
        if (d) adopt(d)
      }, false, 'Relê os bytes como cp1252, sem alterar o arquivo.')
    )
  }
}

// ------------------------------------------------------------------ barra de status

let scanTimer = 0
function scheduleScan() {
  clearTimeout(scanTimer)
  scanTimer = setTimeout(() => {
    info.lost = mode === 'found' ? unrepresentable(view.state.doc.toString(), 10_000).length : 0
    renderBar()
  }, 300)
}

function jumpToBad() {
  const doc = view.state.doc
  const head = view.state.selection.main.to
  const after = unrepresentable(doc.sliceString(head), 1)[0]
  const hit = after ? { from: head + after.from, to: head + after.to } : unrepresentable(doc.toString(), 1)[0]
  if (!hit) return
  view.dispatch({ selection: { anchor: hit.from, head: hit.to }, scrollIntoView: true })
  view.focus()
}

function jumpToLine(n) {
  if (!(n >= 1 && n <= view.state.doc.lines)) return
  const line = view.state.doc.line(n)
  view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true })
  view.focus()
}

function item(text, props = {}) {
  const { onclick, tone, title } = props
  return onclick
    ? $('button', { className: `item link ${tone ?? ''}`, textContent: text, title: title ?? '', onclick })
    : $('span', { className: `item ${tone ?? ''}`, textContent: text, title: title ?? '' })
}

function renderBar() {
  const left = $('div', { className: 'side' })
  const right = $('div', { className: 'side' })
  const file = b.file
  if (mode === 'found') {
    const enc =
      fmt.encoding === 'utf-8'
        ? item('UTF-8 → cp1252', { tone: 'warn', title: 'O arquivo está em UTF-8; ao salvar vai para cp1252.' })
        : item('cp1252', { title: 'Windows-1252, a codificação dos fontes TOTVS. Ao salvar, os bytes continuam cp1252.' })
    left.append(enc, item(fmt.eol === '\r\n' ? 'CRLF' : 'LF', { title: fmt.mixedEol ? 'Fins de linha misturados: ao salvar, todos viram ' + (fmt.eol === '\r\n' ? 'CRLF' : 'LF') : 'Fim de linha' }))
    if (fmt.mixedEol) left.lastChild.classList.add('warn')
    if (dirty) left.append(item('● não salvo', { tone: 'accent', title: 'Ctrl+S grava em cp1252' }))
  }
  if (!editable() && mode !== 'loading') left.append(item('somente leitura', { tone: 'warn' }))
  if (info.lost > 0) {
    left.append(
      item(`${info.lost} ${info.lost === 1 ? 'caractere' : 'caracteres'} fora do cp1252`, {
        tone: 'danger',
        title: 'Esses caracteres (emoji, setas, aspas especiais...) não existem no cp1252 e vão para o arquivo como "?". Clique para ir ao próximo.',
        onclick: jumpToBad
      })
    )
  }
  const r = info.result
  if (info.compiling) right.append(item('compilando…', { tone: 'accent' }))
  else if (r?.error) right.append(item(`✗ ${r.error}`, { tone: 'danger', title: r.error }))
  else if (r?.ok) right.append(item(`✓ compilado${r.warnings ? ` · ${r.warnings} aviso${r.warnings > 1 ? 's' : ''}` : ''}`, { tone: 'ok' }))
  else if (r) {
    const first = r.diagnostics?.find((d) => d.severity === 'error')
    right.append(
      item(`✗ ${r.errors} erro${r.errors === 1 ? '' : 's'}`, {
        tone: 'danger',
        title: first ? `Linha ${first.line}: ${first.message}` : '',
        onclick: first ? () => jumpToLine(first.line) : undefined
      })
    )
  }
  right.append(
    item(mode === 'loading' ? 'abrindo…' : file ? file.name : mode === 'ambiguous' ? 'qual arquivo?' : 'fora do workspace', {
      title: file ? file.path : 'O TDS não achou este arquivo nos workspaces abertos: dá para ler, mas não gravar nem compilar daqui.'
    })
  )
  const st = b.info
  right.append(
    $('button', {
      className: 'item btn-compile',
      title: st.monitorOnly ? 'O servidor conectado é só para monitorar: não compila' : st.connected ? 'Compilar este fonte (Ctrl+F9)' : 'Conecte-se a um ambiente no painel TDS Protheus',
      disabled: !file || info.compiling || st.monitorOnly,
      onclick: () => void compileNow()
    }, '▶ Compilar')
  )
  const pos = view.state.selection.main.head
  const line = view.state.doc.lineAt(pos)
  right.append(item(`Ln ${line.number}, Col ${pos - line.from + 1}`))
  bar.replaceChildren(left, right)
}

// ------------------------------------------------------------------ worker: compilar

const request = (name, input) => orca.plugin.request(name, input ?? {}, { timeoutMs: 60_000 })

async function compileNow() {
  if (!b.file) return toast('O TDS não achou este arquivo nos workspaces abertos no ORCA.', 'warn')
  if (converted || !view.state.doc.eq(savedDoc)) return toast('Há alterações não salvas: salve (Ctrl+S) para compilar o que está na tela.', 'warn')
  info.compiling = true
  renderBar()
  try {
    const r = await request('tds.editor.compile', {})
    if (r && r.ok === false) {
      info.compiling = false
      toast(r.message, 'warn', 7000)
      renderBar()
    }
  } catch (e) {
    info.compiling = false
    toast(String(e?.message ?? e), 'danger')
    renderBar()
  }
}

orca.plugin.on('tds.editor.compiled', (c) => {
  info.compiling = false
  if (c.error) info.result = { error: c.error }
  else info.result = c.result ?? null
  const mine = (c.result?.diagnostics ?? []).filter((d) => !b.file || samePath(d.file, b.file.path))
  view.dispatch({ effects: setDiagnostics.of(mine) })
  renderBar()
})
orca.plugin.on('tds.editor.compiling', () => {
  info.compiling = true
  renderBar()
})
orca.plugin.on('tds.editor.session', (e) => {
  b.info.connected = !!e.connected
  b.info.monitorOnly = !!e.monitorOnly
  renderBar()
})

function samePath(a, c) {
  const n = (p) => String(p).replace(/\\/g, '/').toLowerCase()
  const base = (p) => n(p).split('/').pop()
  // O AppServer às vezes devolve só o nome do fonte.
  return n(a) === n(c) || (!/[\\/]/.test(a) && base(a) === base(c))
}

// O F9 do ORCA compila o último fonte em foco: avisa o worker quando este editor ganha o foco.
window.addEventListener('focus', () => void request('tds.editor.focus', {}).catch(() => undefined))
view.contentDOM.addEventListener('focus', () => void request('tds.editor.focus', {}).catch(() => undefined))

// ------------------------------------------------------------------ fonte e quebra de linha do ORCA

function typography(ty) {
  if (!ty) return
  const st = root.style
  if (ty.cssFontFamily) st.setProperty('--ed-font', ty.cssFontFamily)
  if (ty.fontSize) st.setProperty('--ed-size', `${ty.fontSize}px`)
  if (ty.fontWeight) st.setProperty('--ed-weight', ty.fontWeight)
  if (ty.lineHeight) st.setProperty('--ed-line', ty.lineHeight < 8 ? String(ty.lineHeight) : `${ty.lineHeight}px`)
  st.setProperty('--ed-ligatures', ty.fontLigatures ? 'normal' : 'none')
  view.dispatch({ effects: wrap.reconfigure(ty.wordWrap === 'on' ? EditorView.lineWrapping : []) })
}
orca.host
  .call('editor.readTypography')
  .then(typography)
  .catch(() => undefined)
try {
  orca.on('editor.typography.changed', typography)
} catch {
  /* versão do ORCA sem o evento */
}

renderBar()
void open().then(() => view.focus())
