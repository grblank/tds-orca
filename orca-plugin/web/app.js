// Painel TDS Protheus (HTML + Preact/htm). O worker (src/worker.ts) fala com o daemon tds-orca;
// aqui só se desenha e se pede.
import { html, render, useEffect } from './vendor/preact-htm.js'
import { bootstrap, changed, compile as compileFiles, on, tds } from './lib/bridge.js'
import { plural, set, state, useStore } from './lib/store.js'
import { Button, cx, Empty, Icon, Layers, toast } from './lib/ui.js'
import { ConnectionBar } from './views/connect.js'
import { ServersView } from './views/servers.js'
import { SourcesView } from './views/sources.js'
import { PatchesView } from './views/patches.js'
import { RpoView } from './views/rpo.js'
import { MonitorView } from './views/monitor.js'
import { AgentsView } from './views/agents.js'

const TABS = [
  { id: 'servers', label: 'Servidores', icon: 'server', view: ServersView },
  { id: 'sources', label: 'Fontes', icon: 'file-code', view: SourcesView },
  { id: 'patches', label: 'Pacotes', icon: 'package', view: PatchesView },
  { id: 'rpo', label: 'RPO', icon: 'database', view: RpoView },
  { id: 'monitor', label: 'Monitor', icon: 'users', view: MonitorView },
  { id: 'agents', label: 'Agentes', icon: 'bot', view: AgentsView }
]
const EMPTY_INV = { servers: [], warnings: [], projectRoot: null, projectFile: null }

function rememberTab(tab) {
  try {
    localStorage.setItem('tds.tab', tab)
  } catch {
    /* sem armazenamento: abre em Servidores */
  }
}
function lastTab() {
  try {
    const t = localStorage.getItem('tds.tab')
    return TABS.some((x) => x.id === t) ? t : null
  } catch {
    return null
  }
}

async function boot() {
  try {
    const b = await bootstrap()
    set({
      ready: true,
      engineOk: b.engineOk,
      engineError: b.engineError ?? '',
      session: b.status?.session ?? null,
      busy: b.status?.busy ?? null,
      inventory: b.inventory ?? EMPTY_INV,
      activity: Array.isArray(b.activity) ? b.activity : [],
      current: b.current,
      compileOnSave: !!b.compileOnSave,
      cwd: b.cwd
    })
  } catch (e) {
    set({ ready: true, engineOk: false, engineError: String(e?.message ?? e) })
  }
}

let invTimer = 0
function refreshInventory() {
  clearTimeout(invTimer)
  invTimer = setTimeout(async () => {
    try {
      set({ inventory: await tds('inventory') })
    } catch {
      /* o próximo evento tenta de novo */
    }
  }, 120)
}

function wire() {
  on('tds.event', (e) => {
    if (e.type === 'session') set({ session: e.session ?? null })
    else if (e.type === 'inventory') {
      if (e.cwd !== undefined) set({ cwd: e.cwd })
      refreshInventory()
    } else if (e.type === 'activity') set({ activity: [...state.activity.slice(-299), e.activity] })
    else if (e.type === 'busy') set({ busy: e.op ?? null })
  })
  on('tds.engine', (e) => {
    set({ engineOk: e.ok, engineError: e.error ?? '' })
    if (e.ok) boot()
  })
  on('tds.current', (e) => set({ current: e.file }))
  on('tds.compiled', (c) => {
    set({ compiled: c, compiling: false })
    const r = c.result
    if (c.error) toast({ tone: 'danger', title: `Não compilou ${c.label}`, message: c.error })
    else if (r?.ok) toast({ tone: 'ok', title: `${c.label} compilado`, message: r.warnings ? plural(r.warnings, 'aviso') : undefined })
    else
      toast({
        tone: 'danger',
        title: `${plural(r?.errors ?? 0, 'erro')} em ${c.label}`,
        message: r?.diagnostics?.find((d) => d.severity === 'error')?.message,
        actions: state.tab === 'sources' ? undefined : [{ label: 'Ver problemas', onClick: () => set({ tab: 'sources' }) }]
      })
  })
  try {
    window.orca.settings.onDidChange(async ({ key }) => {
      if (key === 'compileOnSave') set({ compileOnSave: !!(await window.orca.settings.get('compileOnSave')) })
    })
  } catch {
    /* fora do ORCA (pré-visualização) */
  }
  // Os atalhos do ORCA não chegam quando o foco está dentro do painel: repete aqui.
  window.addEventListener('keydown', async (e) => {
    if (!(e.ctrlKey || e.metaKey) || (e.key !== 'F9' && e.key !== 'F10')) return
    e.preventDefault()
    if (!state.session) return toast({ tone: 'warn', title: 'Sem conexão', message: 'Conecte-se a um ambiente na aba Servidores.' })
    if (e.key === 'F9') {
      if (!state.current) return toast({ tone: 'info', title: 'Nenhum fonte atual', message: 'Salve um fonte no editor ou escolha no explorer.' })
      set({ compiling: true })
      compileFiles([state.current]).catch(() => set({ compiling: false }))
    } else {
      const r = await changed().catch(() => ({ files: [] }))
      if (!r.files.length) return toast({ tone: 'info', title: 'Nenhum fonte alterado no git' })
      set({ compiling: true })
      compileFiles(r.files).catch(() => set({ compiling: false }))
    }
  })
}

function App() {
  const s = useStore()
  useEffect(() => {
    wire()
    boot().then(() => {
      const t = lastTab()
      set({ tab: !state.session || !t ? (state.session ? 'sources' : 'servers') : t })
    })
  }, [])

  if (!s.ready) {
    return html`<div class="empty" style="height:100%;justify-content:center"><${Icon} name="loader" class="spin" size=${22} /><span>Abrindo…</span></div>`
  }
  if (!s.engineOk) {
    return html`<div class="view">
        <${Empty}
          icon="alert"
          title="O motor tds-orca não respondeu"
          actions=${html`<${Button} variant="primary" icon="refresh" onClick=${boot}>Tentar de novo<//>`}
        >
          ${s.engineError || 'Sem detalhes.'}
          <br /><br />
          Confira se o comando <span class="mono">tdso</span> está instalado (<span class="mono">npm run dev:install</span> no repositório) ou
          ajuste “Executável tdso” nas configurações do plugin.
        <//>
      </div>
      <${Layers} />`
  }

  const errors = s.compiled?.result && !s.compiled.result.ok ? s.compiled.result.errors : 0
  const counts = {
    servers: s.inventory.warnings?.length ? { n: s.inventory.warnings.length, tone: 'warn' } : null,
    sources: errors ? { n: errors, tone: 'danger' } : null,
    patches: s.patches?.length ? { n: s.patches.length } : null
  }
  const Tab = TABS.find((t) => t.id === s.tab) ?? TABS[0]
  const go = (id) => {
    set({ tab: id })
    rememberTab(id)
  }
  return html`<div id="app">
      <div class="top">
        <${ConnectionBar} />
        <div class="tabs" role="tablist">
          ${TABS.map(
            (t) => html`<button key=${t.id} role="tab" aria-selected=${t.id === Tab.id} class=${cx('tab', t.id === Tab.id && 'on')} onClick=${() => go(t.id)} title=${t.label}>
              <${Icon} name=${t.icon} size=${15} />
              <span class="label">${t.label}</span>
              ${counts[t.id] && html`<span class=${cx('count', counts[t.id].tone && `badge ${counts[t.id].tone}`)} style="height:auto">${counts[t.id].n}</span>`}
            </button>`
          )}
        </div>
      </div>
      <${Tab.view} />
    </div>
    <${Layers} />`
}

render(html`<${App} />`, document.getElementById('root'))
