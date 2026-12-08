// Fontes: o atual (Ctrl+F9), os alterados no git (Ctrl+F10), o explorer do workspace com botão direito
// (o do ORCA não aceita itens de plugin) e os problemas da última compilação.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.js'
import { changed, compile as compileFiles, fsList, fsSearch, openFile, tdsLong } from '../lib/bridge.js'
import { ago, basename, dirname, plural, set, shortPath, state, tierOf } from '../lib/store.js'
import {
  act,
  Banner,
  Button,
  confirmDialog,
  Empty,
  Icon,
  IconButton,
  MonitorOnlyBanner,
  monitorOnlyBlocked,
  nextSelection,
  openMenu,
  SearchInput,
  Section,
  Switch,
  toast,
  toastError,
  Tree
} from '../lib/ui.js'

const SOURCE = /\.(prw|prx|prg|ppx|ppp|tlpp|apw|aph|ahu|apl|4gl|per)$/i
const HEADER = /\.(ch|th)$/i
const isProdLike = () => !state.session?.tier || state.session.tier === 'production'

export async function compile(files, syntaxOnly = false) {
  if (!files.length) return
  if (!state.session) return toastError({ code: 'not_connected' })
  if (monitorOnlyBlocked('Compilar')) return
  set({ compiling: true })
  try {
    await compileFiles(files, syntaxOnly)
  } catch (e) {
    set({ compiling: false })
    toastError(e)
  }
}

/** Apagar do RPO: arquivos ou pastas inteiras (como o "Excluir do RPO" do explorer do TDS). */
export async function deleteFromRpo(paths) {
  if (!state.session) return toastError({ code: 'not_connected' })
  if (monitorOnlyBlocked('Apagar do RPO')) return
  const s = state.session
  const folders = paths.filter((p) => !SOURCE.test(p) && !HEADER.test(p))
  const what =
    paths.length === 1
      ? folders.length
        ? `os fontes da pasta ${basename(paths[0])}`
        : basename(paths[0])
      : `${plural(paths.length, 'item', 'itens')}${folders.length ? ` (com ${plural(folders.length, 'pasta')})` : ''}`
  const ok = await confirmDialog({
    title: `Apagar ${what} do RPO?`,
    tone: 'danger',
    icon: 'trash',
    message: html`Os programas saem do RPO de <b>${s.serverName} / ${s.environment}</b> (${tierOf(s.tier).label.toLowerCase()}). Os arquivos no disco ficam.`,
    details: html`<div class="mono small muted" style="max-height:120px;overflow:auto">
      ${paths.slice(0, 12).map((p) => html`<div class="trunc">${shortPath(p)}</div>`)}
      ${paths.length > 12 && html`<div>… e mais ${paths.length - 12}</div>`}
    </div>`,
    typeToConfirm: isProdLike() ? s.environment : undefined,
    confirm: 'Apagar do RPO'
  })
  if (!ok) return
  await act(() => tdsLong('rpo.delete', { files: paths }), { ok: (r) => `${plural(r?.deleted ?? paths.length, 'programa')} apagado(s) do RPO` })
}

function itemMenu(paths, { isDir } = {}) {
  const single = paths.length === 1
  const file = single && !isDir ? paths[0] : null
  return [
    { label: single ? (isDir ? 'Compilar a pasta' : 'Compilar') : `Compilar ${plural(paths.length, 'item', 'itens')}`, icon: 'hammer', shortcut: single && !isDir ? 'Ctrl+F9' : '', onClick: () => compile(paths) },
    { label: 'Só verificar a sintaxe', icon: 'check', onClick: () => compile(paths, true) },
    file && { label: 'Abrir no editor', icon: 'external', onClick: () => open(file) },
    '-',
    { label: 'Apagar do RPO…', icon: 'trash', danger: true, onClick: () => deleteFromRpo(paths) }
  ]
}

async function open(file) {
  const r = await openFile(file).catch((e) => ({ ok: false, message: e.message }))
  if (!r.ok) toast({ tone: 'warn', title: 'Não abriu', message: r.message })
}

export function SourcesView() {
  const s = state
  return html`<div class="view">
    <${MonitorOnlyBanner} what="Compilar e apagar do RPO" />
    <${Current} />
    <${Problems} />
    <${Changed} />
    <${Explorer} />
    ${!s.session &&
    html`<${Banner} tone="info" title="Sem conexão">Para compilar, conecte-se a um ambiente na aba Servidores. O explorer funciona mesmo assim.<//>`}
  </div>`
}

function Current() {
  const { current, compiling, compileOnSave, session } = state
  const saveAllowed = session && (session.tier === 'homolog' || session.tier === 'development')
  const toggleSave = async (v) => {
    set({ compileOnSave: v })
    try {
      await window.orca.settings.set('compileOnSave', v)
    } catch (e) {
      set({ compileOnSave: !v })
      toastError(e)
    }
  }
  return html`<div class="current">
    ${current
      ? html`<div class="file">
          <div class="ico"><${Icon} name="file-code" size=${17} /></div>
          <div class="grow">
            <div class="trunc" style="font-weight:600">${basename(current)}</div>
            <div class="muted xs trunc" title=${current}>${shortPath(dirname(current))}</div>
          </div>
          <${IconButton} icon="external" title="Abrir no editor" onClick=${() => open(current)} />
        </div>`
      : html`<div class="file">
          <div class="ico"><${Icon} name="file-code" size=${17} /></div>
          <div class="grow muted small">Salve um fonte AdvPL/TLPP no editor e ele aparece aqui. Ou escolha no explorer abaixo.</div>
        </div>`}
    <div class="row wrap">
      <${Button} variant="primary" icon="hammer" kbd="Ctrl+F9" disabled=${!current || compiling || !!session?.monitorOnly} onClick=${() => compile([current])}>
        ${compiling ? 'Compilando…' : 'Compilar'}
      <//>
      <${Button} icon="branch" kbd="Ctrl+F10" disabled=${compiling || !!session?.monitorOnly} onClick=${compileChanged}>Alterados<//>
    </div>
    <${Switch}
      on=${compileOnSave}
      onChange=${toggleSave}
      label="Compilar ao salvar"
      hint=${!compileOnSave
        ? 'Só vale em homologação e desenvolvimento.'
        : !session
          ? 'Ligado. Compila quando houver conexão com homologação ou desenvolvimento.'
          : session.monitorOnly
            ? `Ligado, mas ${session.serverName} é só para monitorar: não compila.`
            : saveAllowed
              ? `Ligado em ${session.environment}.`
              : `Ligado, mas ${session.environment} é ${session.tier ? 'produção' : 'sem tipo'}: lá só compila com Ctrl+F9.`}
    />
  </div>`
}

async function compileChanged() {
  const r = await changed().catch(() => ({ files: [] }))
  if (!r.files.length) return toast({ tone: 'info', title: 'Nenhum fonte alterado no git' })
  await compile(r.files)
}

function Problems() {
  const c = state.compiled
  if (!c && !state.compiling) return null
  const res = c?.result
  const diags = res?.diagnostics ?? []
  const byFile = new Map()
  for (const d of diags) byFile.set(d.file, [...(byFile.get(d.file) ?? []), d])
  const failedFiles = (res?.files ?? []).filter((f) => f.status && !/^(ok|success|compiled)$/i.test(f.status) && !byFile.has(f.file))
  const head = state.compiling
    ? html`<span class="info">compilando…</span>`
    : c.error
      ? html`<span class="danger">falhou</span>`
      : res.ok
        ? html`<span class="ok">ok</span>`
        : html`<span class="danger">${plural(res.errors, 'erro')}</span>`
  return html`<${Section} id="problems" title=${html`Última compilação · ${head}`} actions=${c && html`<${IconButton} icon="refresh" title="Compilar de novo" onClick=${() => compile(c.files)} />`}>
    ${c &&
    html`<div class="list-row">
      <${Icon} name=${c.error || !res?.ok ? 'x-circle' : 'check-circle'} size=${15} class=${c.error || !res?.ok ? 'danger' : 'ok'} />
      <span class="grow trunc">${c.label}</span>
      <span class="muted xs">${ago(c.at)}</span>
    </div>`}
    ${c?.error && html`<div class="pad small danger" style="padding-top:2px">${c.error}</div>`}
    ${res &&
    !c.error &&
    res.ok &&
    !diags.length &&
    html`<div class="muted small" style="padding:0 12px 0 35px">${plural(res.files?.length ?? c.files.length, 'fonte compilado', 'fontes compilados')}${res.warnings ? `, ${plural(res.warnings, 'aviso')}` : ''}.</div>`}
    ${[...byFile].map(
      ([file, ds]) => html`<div key=${file}>
        <div class="list-row click" onClick=${() => open(file)} title=${file}>
          <${Icon} name="file-code" size=${14} class="muted" />
          <span class="trunc" style="font-weight:600">${basename(file)}</span>
          <span class="muted xs trunc grow">${shortPath(dirname(file))}</span>
          <span class="badge danger">${ds.length}</span>
        </div>
        ${ds.map(
          (d) => html`<div class="prob" style="padding-left:30px" onClick=${() => open(d.file)} title="Abrir o fonte">
            <${Icon} name=${d.severity === 'error' ? 'x-circle' : d.severity === 'warning' ? 'alert' : 'info'} size=${14} class=${d.severity === 'error' ? 'danger' : d.severity === 'warning' ? 'warn' : 'info'} />
            <span class="grow" style="overflow-wrap:anywhere">${d.message}</span>
            <span class="loc">linha ${d.line}${d.column ? `:${d.column}` : ''}</span>
          </div>`
        )}
      </div>`
    )}
    ${failedFiles.map(
      (f) => html`<div class="prob" onClick=${() => open(f.file)}>
        <${Icon} name="x-circle" size=${14} class="danger" />
        <span class="grow"><b>${basename(f.file)}</b> <span class="muted">${f.message || f.status}</span></span>
      </div>`
    )}
  <//>`
}

function Changed() {
  const [files, setFiles] = useState(null)
  const load = async () => {
    const r = await changed().catch(() => ({ files: [] }))
    setFiles(r.files)
  }
  useEffect(() => void load(), [state.cwd, state.compiled?.at])
  if (!files) return null
  return html`<${Section}
    id="changed"
    title="Alterados no git"
    count=${files.length}
    open=${true}
    actions=${html`<${IconButton} icon="refresh" title="Atualizar" onClick=${load} />
      <${IconButton} icon="hammer" title="Compilar todos (Ctrl+F10)" disabled=${!files.length} onClick=${() => compile(files)} />`}
  >
    ${files.length
      ? files.map(
          (f) => html`<div
            class="list-row click"
            key=${f}
            title=${f}
            onContextMenu=${(e) => openMenu(e, itemMenu([f]), { header: basename(f) })}
            onClick=${() => open(f)}
          >
            <${Icon} name="file-code" size=${14} class="warn" />
            <span class="trunc">${basename(f)}</span>
            <span class="muted xs trunc grow">${shortPath(dirname(f))}</span>
            <${IconButton} icon="hammer" title="Compilar" size=${14} onClick=${() => compile([f])} />
          </div>`
        )
      : html`<div class="muted small" style="padding:2px 12px">Nenhum fonte AdvPL/TLPP alterado.</div>`}
  <//>`
}

// ---------------------------------------------------------------- explorer do workspace

function Explorer() {
  const root = state.cwd
  const [children, setChildren] = useState(() => new Map())
  const [expanded, setExpanded] = useState(() => new Set())
  const [sel, setSel] = useState(() => new Set())
  const [anchor, setAnchor] = useState(null)
  const [focus, setFocus] = useState(null)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState(null)
  const timer = useRef(0)

  const load = async (dir) => {
    setChildren((m) => new Map(m).set(dir, 'loading'))
    const r = await fsList('sources', dir).catch((e) => ({ ok: false, message: e.message }))
    setChildren((m) => new Map(m).set(dir, r.ok ? r.entries : { error: r.message }))
  }
  useEffect(() => {
    setChildren(new Map())
    setExpanded(new Set())
    setSel(new Set())
    if (root) load(root)
  }, [root])

  useEffect(() => {
    clearTimeout(timer.current)
    const q = query.trim()
    if (!q) return setFound(null)
    timer.current = setTimeout(async () => {
      const r = await fsSearch(q).catch(() => ({ files: [], truncated: false }))
      setFound(r)
    }, 200)
  }, [query])

  if (!root) {
    return html`<${Section} id="explorer" title="Workspace">
      <${Empty} icon="folder" title="Nenhum workspace em foco">Abra a pasta dos fontes no ORCA para navegar e compilar por aqui.<//>
    <//>`
  }

  // Linhas visíveis: busca (lista plana) ou árvore.
  const rows = []
  const kinds = new Map()
  if (found) {
    for (const f of found.files) {
      kinds.set(f.path, f.kind)
      rows.push({ key: f.path, depth: 0, label: f.name, desc: shortPath(dirname(f.path)), icon: f.kind === 'dir' ? 'folder' : 'file-code', iconClass: iconTone(f), title: f.path, actions: hoverActions(f) })
    }
  } else {
    const walk = (dir, depth, parent) => {
      const c = children.get(dir)
      if (c === 'loading' || !c) return
      if (c.error) return rows.push({ key: `${dir}#err`, depth, label: c.error, dim: true })
      for (const f of c) {
        kinds.set(f.path, f.kind)
        const open = expanded.has(f.path)
        const sub = children.get(f.path)
        rows.push({
          key: f.path,
          parent,
          depth,
          label: f.name,
          icon: f.kind === 'dir' ? (open ? 'folder-open' : 'folder') : 'file-code',
          iconClass: iconTone(f),
          expandable: f.kind === 'dir',
          expanded: open,
          loading: open && sub === 'loading',
          title: f.path,
          dim: f.kind === 'file' && HEADER.test(f.name),
          actions: hoverActions(f)
        })
        if (f.kind === 'dir' && open) walk(f.path, depth + 1, f.path)
      }
    }
    walk(root, 0, undefined)
  }
  const order = rows.map((r) => r.key)
  const selected = [...sel].filter((k) => kinds.has(k))

  const toggle = (key) => {
    if (kinds.get(key) !== 'dir') return
    const n = new Set(expanded)
    if (n.has(key)) n.delete(key)
    else {
      n.add(key)
      if (!children.has(key)) load(key)
    }
    setExpanded(n)
  }
  const select = (key, e) => {
    const r = nextSelection(sel, anchor, key, e, order)
    setSel(r.sel)
    setAnchor(r.anchor)
    setFocus(key)
  }
  const activate = (key) => (kinds.get(key) === 'dir' ? toggle(key) : open(key))
  const context = (key, e) => {
    const paths = sel.has(key) ? selected : [key]
    openMenu(e, itemMenu(paths, { isDir: paths.length === 1 && kinds.get(key) === 'dir' }), {
      header: paths.length === 1 ? basename(paths[0]) : plural(paths.length, 'item selecionado', 'itens selecionados')
    })
  }

  return html`<${Section}
    id="explorer"
    title=${`Workspace · ${basename(root)}`}
    actions=${html`<${IconButton} icon="collapse" title="Recolher tudo" onClick=${() => setExpanded(new Set())} />
      <${IconButton} icon="refresh" title="Atualizar" onClick=${() => {
        setChildren(new Map())
        load(root)
        for (const d of expanded) load(d)
      }} />`}
  >
    <div style="padding:2px 12px 6px">
      <${SearchInput} value=${query} onInput=${setQuery} placeholder="Buscar fonte pelo nome" />
    </div>
    ${children.get(root) === 'loading' && !found && html`<div class="muted small pad"><${Icon} name="loader" class="spin" size=${13} /> Lendo a pasta…</div>`}
    ${found && !found.files.length && html`<div class="muted small" style="padding:4px 12px">Nenhum fonte com “${query}”.</div>`}
    <${Tree}
      label="Fontes do workspace"
      rows=${rows}
      selection=${sel}
      focusKey=${focus}
      onSelect=${select}
      onToggle=${toggle}
      onActivate=${activate}
      onContext=${context}
    />
    ${found?.truncated && html`<div class="muted xs" style="padding:4px 12px">Mostrando os primeiros ${found.files.length}. Refine a busca.</div>`}
    <div class="muted xs" style="padding:6px 12px 0">Botão direito para compilar ou apagar do RPO. Ctrl e Shift selecionam vários.</div>
    ${selected.length > 1 &&
    html`<div class="actionbar">
      <span class="small"><b>${selected.length}</b> selecionados</span>
      <span class="spacer"></span>
      <${Button} size="sm" variant="primary" icon="hammer" onClick=${() => compile(selected)}>Compilar<//>
      <${Button} size="sm" icon="trash" onClick=${() => deleteFromRpo(selected)}>Apagar do RPO<//>
      <${IconButton} icon="x" title="Limpar seleção" onClick=${() => setSel(new Set())} />
    </div>`}
  <//>`
}

const iconTone = (f) => (f.kind === 'dir' ? '' : SOURCE.test(f.name) ? 'info' : '')
const hoverActions = (f) =>
  f.kind === 'dir' || SOURCE.test(f.name)
    ? html`<${IconButton} icon="hammer" size=${13} title=${f.kind === 'dir' ? 'Compilar a pasta' : 'Compilar'} onClick=${() => compile([f.path])} />`
    : null
