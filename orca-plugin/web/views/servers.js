// Servidores e ambientes: a árvore do TDS-VSCode, com menu de botão direito, detalhes e cadastro.
import { html, useEffect, useMemo, useState } from '../vendor/preact-htm.js'
import { tds } from '../lib/bridge.js'
import { ACCESS, basename, findServer, plural, SERVER_TYPE, set, state, TIER, tierOf } from '../lib/store.js'
import {
  act,
  Badge,
  Banner,
  Button,
  choose,
  confirmDialog,
  dialog,
  DialogHead,
  Empty,
  Field,
  Icon,
  IconButton,
  KV,
  MonitorBadge,
  openMenu,
  promptDialog,
  SearchInput,
  Section,
  Segmented,
  Switch,
  TierBadge,
  toast,
  Tree
} from '../lib/ui.js'
import { connect, disconnect } from './connect.js'

const isConnected = (sid, env) => state.session?.serverId === sid && (env === undefined || state.session?.environment === env)
const refresh = async () => set({ inventory: await tds('inventory') })
const TIER_OPTIONS = [
  { value: 'production', label: 'Produção' },
  { value: 'homolog', label: 'Homologação' },
  { value: 'development', label: 'Desenvolvimento' },
  { value: null, label: 'Sem tipo' }
]

export function ServersView() {
  const inv = state.inventory
  const [expanded, setExpanded] = useState(() => new Set(inv.servers.length <= 8 ? inv.servers.map((s) => s.id) : []))
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set())
  const [focus, setFocus] = useState(null)
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()

  const rows = useMemo(() => buildRows(inv.servers, expanded, collapsedGroups, q), [inv, expanded, collapsedGroups, q, state.session])
  const selected = focus && rows.some((r) => r.key === focus) ? focus : null
  const sel = new Set(selected ? [selected] : [])

  const toggle = (key) => {
    if (key.startsWith('g|')) {
      const g = new Set(collapsedGroups)
      g.has(key) ? g.delete(key) : g.add(key)
      return setCollapsedGroups(g)
    }
    if (!key.startsWith('s|')) return
    const id = key.slice(2)
    const n = new Set(expanded)
    n.has(id) ? n.delete(id) : n.add(id)
    setExpanded(n)
  }
  const activate = (key) => {
    const [kind, sid, env] = key.split('|')
    if (kind === 'e') return isConnected(sid, env) ? disconnect() : connect(sid, env)
    toggle(key)
  }
  const context = (key, e) => {
    const [kind, sid, env] = key.split('|')
    if (kind === 's') openMenu(e, serverMenu(findServer(sid)), { header: findServer(sid)?.name })
    if (kind === 'e') openMenu(e, envMenu(findServer(sid), env), { header: `${findServer(sid)?.name} / ${env}` })
  }

  if (!inv.servers.length) {
    return html`<div class="view">
      <${Warnings} />
      <${Empty}
        icon="server"
        title="Nenhum servidor cadastrado"
        actions=${html`<${Button} variant="primary" icon="plus" onClick=${() => void serverForm()}>Novo servidor<//>
          <${Button} icon="wrench" onClick=${() => void doctor()}>Diagnóstico<//>`}
      >
        Se você usa o TDS-VSCode, os servidores dele aparecem aqui sozinhos. Se não, cadastre um: basta endereço, porta e o
        appserver.ini (ou o nome do ambiente).
      <//>
    </div>`
  }

  const [kind, sid, env] = (selected ?? '').split('|')
  return html`<div class="view">
    <div class="pad col" style="padding-bottom:6px">
      <div class="row">
        <${Button} variant="primary" size="sm" icon="plus" onClick=${() => void serverForm()}>Novo servidor<//>
        <span class="spacer"></span>
        <${IconButton} icon="refresh" title="Recarregar a lista" onClick=${() => act(refresh)} />
        <${IconButton} icon="wrench" title="Diagnóstico da instalação e do cadastro" onClick=${() => void doctor()} />
        <${IconButton} icon="share" title="Compartilhar servidores com a equipe (tds-orca.yaml)" onClick=${share} />
      </div>
      ${inv.servers.length > 5 && html`<${SearchInput} value=${query} onInput=${setQuery} placeholder="Filtrar servidores e ambientes" />`}
    </div>
    <${Warnings} />
    <${Section} id="servers" title="Servidores" count=${inv.servers.length}>
      ${rows.length
        ? html`<${Tree}
            label="Servidores"
            rows=${rows}
            selection=${sel}
            focusKey=${selected}
            onSelect=${(k) => setFocus(k)}
            onToggle=${toggle}
            onActivate=${activate}
            onContext=${context}
          />`
        : html`<div class="muted small pad">Nada com “${query}”.</div>`}
      <div class="muted xs" style="padding:6px 12px 0">Duplo clique no ambiente conecta. Botão direito mostra o resto.</div>
    <//>
    ${kind === 'e' && findServer(sid) && html`<${EnvDetail} server=${findServer(sid)} env=${env} />`}
    ${kind === 's' && findServer(sid) && html`<${ServerDetail} server=${findServer(sid)} />`}
  </div>`
}

function buildRows(servers, expanded, collapsedGroups, q) {
  const match = (s) =>
    !q ||
    s.name.toLowerCase().includes(q) ||
    s.address.toLowerCase().includes(q) ||
    (s.group ?? '').toLowerCase().includes(q) ||
    s.environments.some((e) => e.name.toLowerCase().includes(q))
  const list = servers.filter(match)
  const groups = new Map()
  for (const s of list) {
    const g = s.group?.trim() || ''
    groups.set(g, [...(groups.get(g) ?? []), s])
  }
  const useGroups = groups.size > 1 || (groups.size === 1 && !groups.has(''))
  const rows = []
  const names = [...groups.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
  for (const g of names) {
    const gkey = `g|${g}`
    let depth = 0
    if (useGroups) {
      const open = !collapsedGroups.has(gkey)
      rows.push({ key: gkey, depth: 0, label: g || 'Sem grupo', icon: open ? 'folder-open' : 'folder', expandable: true, expanded: open, badges: html`<span class="muted xs">${groups.get(g).length}</span>` })
      if (!open) continue
      depth = 1
    }
    for (const s of groups.get(g).sort((a, b) => a.name.localeCompare(b.name))) {
      const open = expanded.has(s.id) || !!q
      const conn = isConnected(s.id)
      rows.push({
        key: `s|${s.id}`,
        parent: useGroups ? gkey : undefined,
        depth,
        label: s.name,
        desc: `${s.address}:${s.port}`,
        icon: 'server',
        iconClass: conn ? 'ok' : '',
        expandable: true,
        expanded: open,
        title: `${s.name} · ${SERVER_TYPE[s.type] ?? s.type} · ${s.address}:${s.port}${s.buildVersion ? ` · build ${s.buildVersion}` : ''}`,
        badges: html`${s.origin === 'tds' && html`<${Badge} title="Cadastro do TDS-VSCode (o tds-orca só lê)">TDS<//>`}
        ${s.origin === 'project' && html`<${Badge} tone="info" title="Do tds-orca.yaml do projeto">projeto<//>`}
        ${s.monitorOnly && html`<${MonitorBadge} />`}
        ${s.missingIncludes?.length > 0 && html`<span class="warn" title="Pasta de include que não existe nesta máquina"><${Icon} name="alert" size=${13} /></span>`}`,
        actions: html`<${IconButton} icon="more" title="Mais ações" size=${14} onClick=${(e) => openMenu(e, serverMenu(s), { header: s.name })} />`
      })
      if (!open) continue
      if (!s.environments.length) {
        rows.push({ key: `x|${s.id}`, parent: `s|${s.id}`, depth: depth + 1, label: 'Nenhum ambiente: botão direito no servidor para adicionar', dim: true })
      }
      for (const e of s.environments) {
        if (q && !s.name.toLowerCase().includes(q) && !e.name.toLowerCase().includes(q) && !s.address.includes(q)) continue
        const c = isConnected(s.id, e.name)
        rows.push({
          key: `e|${s.id}|${e.name}`,
          parent: `s|${s.id}`,
          depth: depth + 1,
          label: e.name,
          icon: c ? 'plug' : 'layers',
          iconClass: c ? 'ok' : '',
          title: `${e.name} · ${tierOf(e.tier).label} · agentes: ${ACCESS[e.agentAccess]?.label ?? e.agentAccess}${e.savedLogin ? ' · login salvo' : ''}`,
          badges: html`${e.savedLogin && html`<span class="muted" title="Login salvo: entra sem senha"><${Icon} name="key" size=${12} /></span>`}
            ${c ? html`<${Badge} tone="ok">conectado<//>` : html`<${TierBadge} tier=${e.tier} />`}`,
          actions: c
            ? html`<${IconButton} icon="unlink" title="Desconectar" size=${14} onClick=${disconnect} />`
            : html`<${IconButton} icon="plug" title="Conectar" size=${14} onClick=${() => connect(s.id, e.name)} />`
        })
      }
    }
  }
  return rows
}

// ---------------------------------------------------------------- menus

function serverMenu(s) {
  if (!s) return []
  return [
    s.environments.length === 1 && { label: `Conectar em ${s.environments[0].name}`, icon: 'plug', onClick: () => connect(s.id, s.environments[0].name) },
    { label: 'Adicionar ambiente…', icon: 'plus', onClick: () => addEnvironment(s) },
    { label: 'Ler ambientes do appserver.ini…', icon: 'file-text', onClick: () => importIni(s) },
    { label: 'Testar conexão', icon: 'zap', onClick: () => testServer(s) },
    '-',
    { label: 'Editar…', icon: 'pencil', onClick: () => serverForm(s) },
    { label: 'Pastas de include…', icon: 'folder', onClick: () => serverForm(s) },
    { label: 'Só monitorar', icon: 'eye', checked: !!s.monitorOnly, onClick: () => setMonitorOnly(s, !s.monitorOnly) },
    s.linkedWith?.length
      ? { label: 'Não é o mesmo que os ligados', icon: 'unlink', onClick: () => act(() => tds('servers.unlink', { server: s.id }), { ok: 'Ligação desfeita' }) }
      : { label: 'É o mesmo AppServer que…', icon: 'link', onClick: () => linkServer(s) },
    '-',
    { label: 'Remover servidor', icon: 'trash', danger: true, disabled: isConnected(s.id), onClick: () => removeServer(s) }
  ]
}

function envMenu(s, envName) {
  if (!s) return []
  const e = s.environments.find((x) => x.name === envName)
  const c = isConnected(s.id, envName)
  return [
    c ? { label: 'Desconectar', icon: 'unlink', onClick: disconnect } : { label: 'Conectar', icon: 'plug', shortcut: 'Enter', onClick: () => connect(s.id, envName) },
    '-',
    { header: 'Tipo do ambiente' },
    ...TIER_OPTIONS.map((t) => ({
      label: t.label,
      icon: t.value === 'production' ? 'shield' : t.value ? 'layers' : 'info',
      checked: (e?.tier ?? null) === t.value,
      onClick: () => setTier(s, envName, t.value)
    })),
    '-',
    e?.savedLogin && { label: 'Esquecer login salvo', icon: 'key', onClick: () => forgetLogin(s, envName) },
    { label: 'Acesso de agentes…', icon: 'bot', onClick: () => set({ tab: 'agents' }) },
    { label: 'Remover ambiente', icon: 'trash', danger: true, disabled: c, onClick: () => removeEnv(s, envName) }
  ]
}

// ---------------------------------------------------------------- ações

/** "Só monitorar": marcar é na hora; liberar pede confirmação (passa a compilar e aplicar pacotes ali). */
export async function setMonitorOnly(s, on) {
  if (!on) {
    const ok = await confirmDialog({
      title: `Liberar ${s.name}?`,
      message: `Compilar, aplicar pacotes e alterar o RPO voltam a funcionar em ${s.name} (${s.address}:${s.port}). Agentes seguem a política de cada ambiente.`,
      confirm: 'Liberar',
      tone: 'warn',
      icon: 'eye'
    })
    if (!ok) return
  }
  await act(() => tds('servers.setMonitorOnly', { server: s.id, on }), {
    ok: on ? `${s.name}: só monitorar` : `${s.name}: liberado`
  })
}

export async function setTier(s, env, tier) {
  await act(() => tds('environment.setTier', { server: s.id, environment: env, tier }), {
    ok: `${s.name} / ${env}: ${tierOf(tier).label.toLowerCase()}`
  })
}

async function forgetLogin(s, env) {
  await act(() => tds('session.forget', { server: s.id, environment: env }), { ok: 'Login esquecido: na próxima vez o servidor pede a senha' })
}

async function addEnvironment(s) {
  const name = await promptDialog({
    title: `Novo ambiente em ${s.name}`,
    icon: 'layers',
    label: 'Nome do ambiente',
    hint: 'Como está no appserver.ini (a seção que tem SourcePath).',
    confirm: 'Adicionar'
  })
  if (name) await act(() => tds('environment.add', { server: s.id, environment: name }), { ok: `Ambiente ${name} adicionado` })
}

async function importIni(s) {
  const [file] = await choose({ kind: 'file', title: `appserver.ini de ${s.name}`, purpose: 'ini' })
  if (!file) return
  const dry = await act(() => tds('environment.importIni', { server: s.id, file, dryRun: true }))
  if (!dry) return
  if (!dry.wouldAdd.length) {
    return toast({ tone: 'info', title: 'Nada novo', message: `Os ${plural(dry.environments.length, 'ambiente')} do ini já estão cadastrados.` })
  }
  const ok = await confirmDialog({
    title: `Adicionar ${plural(dry.wouldAdd.length, 'ambiente')}?`,
    icon: 'file-text',
    message: html`<div class="row wrap">${dry.wouldAdd.map((e) => html`<span class="chip" style="padding-right:9px">${e}</span>`)}</div>`,
    details:
      dry.portMatches === false
        ? html`<${Banner} tone="warn" title=${`A porta do ini (${dry.tcpPort}) é diferente da cadastrada (${s.port}).`}>Confira se é o appserver.ini deste servidor.<//>`
        : null,
    confirm: 'Adicionar'
  })
  if (ok) await act(() => tds('environment.importIni', { server: s.id, file }), { ok: (r) => `${plural(r.added.length, 'ambiente')} adicionado(s)` })
}

async function testServer(s) {
  await act(() => tds('servers.validate', { address: s.address, port: s.port, type: s.type }), {
    ok: (r) => `${s.name} respondeu: build ${r.build}`,
    error: `${s.name} não respondeu`
  })
}

async function removeServer(s) {
  const ok = await confirmDialog({
    title: `Remover ${s.name}?`,
    tone: 'danger',
    message:
      s.origin === 'tds'
        ? 'Ele some daqui. O cadastro do TDS-VSCode não é alterado: o tds-orca só deixa de mostrar.'
        : 'Remove o cadastro e os logins salvos dele no tds-orca.',
    confirm: 'Remover'
  })
  if (ok) await act(() => tds('servers.remove', { server: s.id }), { ok: `${s.name} removido` })
}

async function removeEnv(s, env) {
  const ok = await confirmDialog({ title: `Remover o ambiente ${env}?`, tone: 'danger', message: `Só do cadastro de ${s.name}. Nada muda no servidor.`, confirm: 'Remover' })
  if (ok) await act(() => tds('environment.remove', { server: s.id, environment: env }), { ok: `Ambiente ${env} removido` })
}

async function linkServer(s) {
  const others = state.inventory.servers.filter((x) => x.id !== s.id)
  const other = await dialog(
    (close) => html`<${DialogHead} icon="link" title="É o mesmo AppServer que…" sub=${`${s.name} (${s.address}:${s.port})`} />
      <div class="dialog-b">
        <div class="muted small">Cadastros ligados dividem o tipo dos ambientes: marcar produção num vale para o outro.</div>
        <div style="max-height:300px;overflow:auto;margin:0 -8px">
          ${others.map(
            (o) => html`<div class="list-row click" onClick=${() => close(o)}>
              <${Icon} name="server" size=${15} class="muted" />
              <span class="grow trunc">${o.name}</span>
              <span class="muted small">${o.address}:${o.port}</span>
            </div>`
          )}
        </div>
      </div>
      <div class="dialog-f"><button class="btn" onClick=${() => close(null)}>Cancelar</button></div>`
  )
  if (other) await act(() => tds('servers.link', { server: s.id, sameAs: other.id }), { ok: `${s.name} e ${other.name} ligados` })
}

async function share() {
  const ok = await confirmDialog({
    title: 'Compartilhar com a equipe?',
    icon: 'share',
    message: html`Grava o <span class="mono">tds-orca.yaml</span> na raiz do repositório aberto, com servidores, ambientes, includes e tipos.
      Quem clonar já abre tudo configurado.`,
    details: html`<div class="muted small">Não vão usuários, senhas nem tokens. Depois é só fazer commit do arquivo.</div>`,
    confirm: 'Gravar tds-orca.yaml'
  })
  if (ok) await act(() => tds('project.share'), { ok: (r) => `Gravado ${r?.file ? basename(r.file) : 'tds-orca.yaml'}: faça commit para a equipe` })
}

// ---------------------------------------------------------------- avisos do cadastro

function Warnings() {
  const ws = state.inventory.warnings ?? []
  if (!ws.length) return null
  const dismiss = (w) => html`<${Button} size="sm" variant="ghost" onClick=${() => act(() => tds('warnings.dismiss', { id: w.id }))}>Dispensar<//>`
  const pickInclude = async (sid, replace) => {
    const s = findServer(sid)
    const paths = await choose({ kind: 'folder', multiple: true, title: `Pasta de include de ${s?.name}`, purpose: 'includes' })
    if (!paths.length || !s) return
    const includes = [...new Set([...s.includes.filter((p) => p !== replace), ...paths])]
    await act(() => tds('servers.update', { server: sid, includes }), { ok: 'Pasta de include salva' })
  }
  const actions = (w) => {
    switch (w.kind) {
      case 'duplicate':
        return html`<${Button} size="sm" icon="link" onClick=${() => act(() => tds('servers.link', { server: w.servers[0], sameAs: w.servers[1] }), { ok: 'Ligados' })}>É o mesmo<//>
          <${Button} size="sm" onClick=${() => act(() => tds('servers.notSame', { server: w.servers[0], other: w.servers[1] }))}>Não é<//>`
      case 'includes-differ': {
        const folder = w.id.slice(4 + w.servers[0].length + 1)
        return html`<${Button} size="sm" icon="folder" onClick=${() => {
          const s = findServer(w.servers[0])
          return act(() => tds('servers.update', { server: s.id, includes: [...s.includes, folder] }), { ok: `${s.name} usa ${basename(folder)} agora` })
        }}>Usar a mesma pasta<//>${dismiss(w)}`
      }
      case 'include-missing': {
        const missing = w.id.slice(5 + w.servers[0].length + 1)
        return html`<${Button} size="sm" icon="folder-open" onClick=${() => pickInclude(w.servers[0], missing)}>Escolher a pasta…<//>${dismiss(w)}`
      }
      case 'no-includes':
        return html`<${Button} size="sm" icon="folder-open" onClick=${() => pickInclude(w.servers[0])}>Escolher pasta de include…<//>${dismiss(w)}`
      case 'project-pending':
        return html`<${Button} size="sm" variant="primary" onClick=${acceptProject}>Revisar e aceitar<//>`
      case 'unclassified':
        return html`<${Button} size="sm" variant="primary" icon="layers" onClick=${() => void classifyDialog()}>Definir os tipos<//>`
      default:
        return dismiss(w)
    }
  }
  const tone = (w) => (w.kind === 'no-includes' || w.kind === 'include-missing' ? 'danger' : w.kind === 'unclassified' || w.kind === 'project-pending' ? 'info' : 'warn')
  return html`<${Section} id="warnings" title="Para resolver" count=${ws.length}>
    ${ws.map((w) => html`<${Banner} key=${w.id} tone=${tone(w)} actions=${actions(w)}>${w.message}<//>`)}
  <//>`
}

async function acceptProject() {
  const ok = await confirmDialog({
    title: 'Aceitar os tipos do tds-orca.yaml?',
    icon: 'shield',
    tone: 'warn',
    message: 'O arquivo do projeto marca ambientes como homologação ou desenvolvimento. Isso deixa agentes de IA compilarem neles.',
    details: html`<div class="muted small">${state.inventory.warnings.find((w) => w.kind === 'project-pending')?.message}</div>`,
    confirm: 'Aceitar'
  })
  if (ok) await act(() => tds('project.accept'), { ok: (r) => `${plural(r?.accepted ?? 0, 'tipo aceito', 'tipos aceitos')}` })
}

/** Definir o tipo de vários ambientes de uma vez (os que estão "sem tipo"). */
async function classifyDialog() {
  const items = state.inventory.servers.flatMap((s) => s.environments.filter((e) => !e.tier).map((e) => ({ server: s, env: e.name, suggested: e.suggestedTier ?? null })))
  await dialog((close) => html`<${Classify} items=${items} close=${close} />`, { wide: true })
}
function Classify({ items, close }) {
  // Já vem com a sugestão pelo nome (prod, hml, teste, dev...): na maioria dos casos é só salvar.
  const [choice, setChoice] = useState(() => Object.fromEntries(items.map((i) => [`${i.server.id}|${i.env}`, i.suggested])))
  const chosen = Object.values(choice).filter(Boolean).length
  const save = async () => {
    const payload = items
      .map((i) => ({ server: i.server.id, environment: i.env, tier: choice[`${i.server.id}|${i.env}`] }))
      .filter((i) => i.tier)
    const r = await act(() => tds('environment.setTier', { items: payload }), { ok: `${plural(payload.length, 'ambiente')} com tipo` })
    if (r) close(true)
  }
  return html`<${DialogHead} icon="layers" title="Tipo de cada ambiente" sub="Sem tipo, o ambiente é tratado como produção: agentes só leem e compilar ao salvar não vale." />
    <div class="dialog-b" style="gap:4px">
      ${items.map((i) => {
        const k = `${i.server.id}|${i.env}`
        return html`<div class="col" style="gap:5px;padding:6px 0 8px;border-bottom:1px solid var(--border)" key=${k}>
          <div class="trunc"><b>${i.env}</b> <span class="muted small">${i.server.name}</span>${i.suggested && html` <span class="muted xs">· sugerido pelo nome</span>`}</div>
          <${Segmented}
            cols=${3}
            value=${choice[k]}
            onChange=${(v) => setChoice({ ...choice, [k]: v })}
            options=${[
              { value: 'production', label: 'Produção' },
              { value: 'homolog', label: 'Homologação' },
              { value: 'development', label: 'Desenvolvimento' }
            ]}
          />
        </div>`
      })}
    </div>
    <div class="dialog-f">
      <button class="btn" onClick=${() => close(false)}>Cancelar</button>
      <${Button} variant="primary" disabled=${!chosen} onClick=${save}>Salvar ${chosen || ''}<//>
    </div>`
}

// ---------------------------------------------------------------- detalhes

function EnvDetail({ server: s, env: envName }) {
  const e = s.environments.find((x) => x.name === envName)
  if (!e) return null
  const c = isConnected(s.id, envName)
  const t = tierOf(e.tier)
  const source = { project: 'definido no tds-orca.yaml do projeto', user: 'definido por você', linked: 'vem de um cadastro ligado a este' }[e.tierSource]
  return html`<div class="detail card">
    <div class="detail-h">
      <${Icon} name=${c ? 'plug' : 'layers'} size=${18} class=${c ? 'ok' : 'muted'} />
      <div class="grow">
        <div class="name trunc">${e.name}</div>
        <div class="muted small trunc">${s.name} · ${s.address}:${s.port}</div>
      </div>
      ${c
        ? html`<${Button} icon="unlink" onClick=${disconnect}>Desconectar<//>`
        : html`<${Button} variant="primary" icon="plug" onClick=${() => connect(s.id, e.name)}>Conectar<//>`}
    </div>
    <div class="sub-h">Tipo do ambiente</div>
    <${Segmented} full value=${e.tier ?? null} onChange=${(v) => setTier(s, e.name, v)} options=${TIER_OPTIONS} />
    <div class="muted xs" style="margin-top:6px">
      ${e.tier ? `${t.label}${source ? `, ${source}` : ''}.` : 'Sem tipo: tratado como produção até você escolher.'}
      ${e.suggestedTier && !e.tier ? ` Pelo nome, parece ${TIER[e.suggestedTier].label.toLowerCase()}.` : ''}
    </div>
    ${e.pendingTier &&
    html`<${Banner} tone="info" title=${`O projeto propõe ${TIER[e.pendingTier].label.toLowerCase()}`}>Aceite em “Para resolver”, no topo.<//>`}
    <div class="sub-h">Neste ambiente</div>
    <${KV}
      rows=${[
        ['Agentes de IA', html`<span>${ACCESS[e.agentAccess]?.label ?? e.agentAccess}</span> <a href="#" class="small" onClick=${(ev) => (ev.preventDefault(), set({ tab: 'agents' }))}>mudar</a>`],
        ['Compilar ao salvar', e.tier === 'homolog' || e.tier === 'development' ? 'pode (se ligado na aba Fontes)' : 'nunca (só Ctrl+F9)'],
        ['Login', e.savedLogin ? html`salvo${e.lastUser ? ` (${e.lastUser})` : ''} · <a href="#" class="small" onClick=${(ev) => (ev.preventDefault(), forgetLogin(s, e.name))}>esquecer</a>` : 'pede senha']
      ]}
    />
  </div>`
}

function ServerDetail({ server: s }) {
  const [test, setTest] = useState(null)
  const runTest = async () => {
    setTest({ busy: true })
    try {
      const r = await tds('servers.validate', { address: s.address, port: s.port, type: s.type })
      setTest({ ok: true, text: `Respondeu: build ${r.build}${s.buildVersion && r.build !== s.buildVersion ? ` (cadastrado com ${s.buildVersion})` : ''}` })
    } catch (e) {
      setTest({ ok: false, text: e.message })
    }
  }
  return html`<div class="detail card">
    <div class="detail-h">
      <${Icon} name="server" size=${18} class=${isConnected(s.id) ? 'ok' : 'muted'} />
      <div class="grow">
        <div class="name trunc">${s.name}</div>
        <div class="muted small">${SERVER_TYPE[s.type] ?? s.type}${s.group ? ` · ${s.group}` : ''}</div>
      </div>
      <${IconButton} icon="more" title="Mais ações" onClick=${(e) => openMenu(e, serverMenu(s), { header: s.name })} />
    </div>
    <${KV}
      rows=${[
        ['Endereço', html`<span class="mono">${s.address}:${s.port}</span>`],
        ['Build', s.buildVersion || '—'],
        ['Cadastro', { tds: 'TDS-VSCode (só leitura)', tdso: 'tds-orca', project: 'tds-orca.yaml do projeto' }[s.origin] ?? s.origin],
        ['Uso', s.monitorOnly ? html`<${MonitorBadge} />` : 'compilar, pacotes e monitor'],
        s.linkedWith?.length > 0 && ['Mesmo AppServer que', s.linkedWith.map((id) => findServer(id)?.name ?? id).join(', ')],
        [
          'Includes',
          s.includes.length
            ? html`<div class="col" style="gap:2px">${s.includes.map(
                (p) => html`<span class=${s.missingIncludes?.includes(p) ? 'mono danger' : 'mono'} title=${s.missingIncludes?.includes(p) ? 'Não existe nesta máquina' : p}>${p}</span>`
              )}</div>`
            : html`<span class="warn">nenhuma (usa as globais, se houver)</span>`
        ]
      ]}
    />
    <div style="margin-top:12px">
      <${Switch}
        on=${!!s.monitorOnly}
        onChange=${(v) => setMonitorOnly(s, v)}
        label="Só monitorar"
        hint="Para a produção que não se compila daqui: bloqueia compilar, aplicar pacote e alterar o RPO (para você e para agentes)."
      />
    </div>
    <div class="row wrap" style="margin-top:12px">
      <${Button} size="sm" icon="zap" onClick=${runTest} disabled=${test?.busy}>Testar conexão<//>
      <${Button} size="sm" icon="pencil" onClick=${() => void serverForm(s)}>Editar<//>
      <${Button} size="sm" icon="plus" onClick=${() => addEnvironment(s)}>Ambiente<//>
    </div>
    ${test &&
    html`<div class="status-line" style="margin-top:8px">
      ${test.busy
        ? html`<${Icon} name="loader" size=${14} class="spin" /><span class="muted">Testando ${s.address}:${s.port}…</span>`
        : html`<${Icon} name=${test.ok ? 'check-circle' : 'x-circle'} size=${14} class=${test.ok ? 'ok' : 'danger'} /><span>${test.text}</span>`}
    </div>`}
  </div>`
}

// ---------------------------------------------------------------- diagnóstico

async function doctor() {
  await dialog((close) => html`<${Doctor} close=${close} />`, { wide: true })
}
function Doctor({ close }) {
  const [r, setR] = useState(null)
  const [error, setError] = useState('')
  const run = async (probe) => {
    setError('')
    try {
      setR(await tds('doctor', { probe }))
    } catch (e) {
      setError(e.message)
    }
  }
  useEffect(() => void run(false), [])
  const ico = { ok: ['check-circle', 'ok'], warn: ['alert', 'warn'], error: ['x-circle', 'danger'] }
  return html`<${DialogHead} icon="wrench" title="Diagnóstico" sub=${r ? `${plural(r.servers, 'servidor', 'servidores')}, ${plural(r.environments, 'ambiente')}` : 'Verificando…'} />
    <div class="dialog-b" style="gap:6px">
      ${error && html`<${Banner} tone="danger" title=${error} />`}
      ${!r && !error && html`<div class="row muted"><${Icon} name="loader" class="spin" /> Verificando…</div>`}
      ${r?.checks.map(
        (c) => html`<div class="row" style="align-items:flex-start;gap:8px">
          <${Icon} name=${ico[c.status][0]} size=${15} class=${ico[c.status][1]} />
          <div class="grow">
            <div style="overflow-wrap:anywhere">${c.title}</div>
            ${c.detail && html`<div class="muted small" style="overflow-wrap:anywhere">${c.detail}</div>`}
            ${c.fix && html`<div class="small info" style="overflow-wrap:anywhere">${c.fix}</div>`}
          </div>
        </div>`
      )}
    </div>
    <div class="dialog-f">
      <${Button} icon="zap" onClick=${() => run(true)} title="Pergunta a cada AppServer a build (sem login)">Testar cada servidor<//>
      <button class="btn primary" onClick=${() => close()}>Fechar</button>
    </div>`
}

// ---------------------------------------------------------------- cadastro (novo e editar)

/** As duas últimas partes do caminho: distingue .../ws/includes de .../fontes/includes. */
const tail2 = (p) => String(p).split(/[\\/]/).filter(Boolean).slice(-2).join('/')

export function serverForm(server) {
  return dialog((close) => html`<${ServerForm} server=${server} close=${close} />`, { wide: true, sticky: true })
}

function ServerForm({ server, close }) {
  const editing = !!server
  const [type, setType] = useState(server?.type ?? 'totvs_server_protheus')
  const [name, setName] = useState(server?.name ?? '')
  const [address, setAddress] = useState(server?.address ?? '')
  const [port, setPort] = useState(server?.port ? String(server.port) : '')
  const [group, setGroup] = useState(server?.group ?? '')
  const [includes, setIncludes] = useState(server?.includes ?? [])
  const [envs, setEnvs] = useState([])
  const [envText, setEnvText] = useState('')
  const [monitorOnly, setMonitorOnlyField] = useState(!!server?.monitorOnly)
  const [test, setTest] = useState(null)
  const [ini, setIni] = useState(null)
  const [error, setError] = useState('')
  const [suggest, setSuggest] = useState([])
  useEffect(() => {
    tds('servers.suggestIncludes')
      .then((r) => setSuggest(r ?? []))
      .catch(() => undefined)
  }, [])
  const groups = [...new Set(state.inventory.servers.map((s) => s.group).filter(Boolean))]
  const portN = Number(port)
  const valid = name.trim() && address.trim() && portN > 0 && portN < 65536

  const runTest = async () => {
    setTest({ busy: true })
    try {
      const r = await tds('servers.validate', { address: address.trim(), port: portN, type })
      setTest({ ok: true, build: r.build, secure: r.secure, text: `Respondeu: build ${r.build}${r.secure ? ' (SSL)' : ''}` })
    } catch (e) {
      setTest({ ok: false, text: e.message })
    }
  }
  const addFolders = async () => {
    const paths = await choose({ kind: 'folder', multiple: true, title: 'Pastas de include (.ch / .th)', purpose: 'includes' })
    if (paths.length) setIncludes([...new Set([...includes, ...paths])])
  }
  const readIni = async () => {
    const [file] = await choose({ kind: 'file', title: 'appserver.ini do servidor', purpose: 'ini' })
    if (!file) return
    try {
      const r = await tds('ini.read', { file })
      setIni({ file, ...r })
      setEnvs([...new Set([...envs, ...r.environments.map((e) => e.name)])])
      if (!port && r.tcpPort) setPort(String(r.tcpPort))
    } catch (e) {
      setIni({ file, error: e.message })
    }
  }
  const addEnvText = () => {
    const names = envText.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)
    if (names.length) setEnvs([...new Set([...envs, ...names])])
    setEnvText('')
  }
  const save = async () => {
    setError('')
    const pending = envText.trim() ? [...new Set([...envs, ...envText.split(/[,;\s]+/).filter(Boolean)])] : envs
    try {
      if (editing) {
        await tds('servers.update', { server: server.id, name: name.trim(), group: group.trim(), address: address.trim(), port: portN, includes, monitorOnly })
        toast({ tone: 'ok', title: `${name.trim()} salvo` })
      } else {
        const r = await tds('servers.add', {
          name: name.trim(),
          type,
          address: address.trim(),
          port: portN,
          ...(group.trim() ? { group: group.trim() } : {}),
          includes,
          environments: pending,
          monitorOnly,
          ...(test?.ok && test.build ? { buildVersion: test.build, secure: !!test.secure } : {})
        })
        toast({ tone: 'ok', title: `${r?.name ?? name.trim()} cadastrado`, message: pending.length ? 'Escolha o tipo de cada ambiente na árvore.' : 'Adicione um ambiente para conectar.' })
      }
      close(true)
    } catch (e) {
      setError(e.message)
    }
  }

  return html`<${DialogHead} icon="server" title=${editing ? `Editar ${server.name}` : 'Novo servidor'} sub=${editing ? null : 'Os mesmos campos do “New Server” do TDS-VSCode.'} />
    <div class="dialog-b">
      ${!editing &&
      html`<${Field} label="Tipo">
        <${Segmented}
          value=${type}
          onChange=${setType}
          options=${[
            { value: 'totvs_server_protheus', label: 'Protheus' },
            { value: 'totvs_server_logix', label: 'Logix' },
            { value: 'totvs_server_totvstec', label: 'TOTVS Tec' }
          ]}
        />
      <//>`}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <${Field} label="Nome">
          <input class="input" autofocus value=${name} placeholder="Ex.: Homologação" onInput=${(e) => setName(e.target.value)} />
        <//>
        <${Field} label="Grupo (opcional)">
          <input class="input" list="tds-groups" value=${group} placeholder="Ex.: Cliente A" onInput=${(e) => setGroup(e.target.value)} />
          <datalist id="tds-groups">${groups.map((g) => html`<option value=${g} />`)}</datalist>
        <//>
      </div>
      <div style="display:grid;grid-template-columns:1fr 96px;gap:10px">
        <${Field} label="Endereço">
          <input class="input mono" value=${address} placeholder="10.0.0.10 ou servidor.empresa" onInput=${(e) => (setAddress(e.target.value), setTest(null))} />
        <//>
        <${Field} label="Porta">
          <input class="input mono" inputmode="numeric" value=${port} placeholder="1234" onInput=${(e) => (setPort(e.target.value.replace(/\D/g, '')), setTest(null))} />
        <//>
      </div>
      <div class="row">
        <${Button} size="sm" icon="zap" disabled=${!address.trim() || !(portN > 0) || test?.busy} onClick=${runTest}>Testar conexão<//>
        ${test &&
        html`<span class="status-line">
          ${test.busy
            ? html`<${Icon} name="loader" size=${14} class="spin" /><span class="muted">Perguntando a build…</span>`
            : html`<${Icon} name=${test.ok ? 'check-circle' : 'x-circle'} size=${14} class=${test.ok ? 'ok' : 'danger'} /><span>${test.text}</span>`}
        </span>`}
      </div>

      <${Field} label="Pastas de include" hint="Onde estão os .ch/.th (protheus.ch e companhia). Sem elas a compilação falha.">
        <div class="col" style="gap:4px">
          ${includes.map(
            (p) => html`<div class="path-item" key=${p}>
              <${Icon} name="folder" size=${14} class="muted" />
              <span class="mono trunc" title=${p}>${p}</span>
              <${IconButton} icon="x" title="Tirar" size=${13} onClick=${() => setIncludes(includes.filter((x) => x !== p))} />
            </div>`
          )}
          <div class="row wrap">
            <${Button} size="sm" icon="folder-open" onClick=${addFolders}>Escolher pasta…<//>
            ${suggest
              .filter((x) => !includes.includes(x.path))
              .slice(0, 3)
              .map(
                (x) => html`<button class="chip" style="cursor:pointer;border:0;padding-right:9px" title=${`${x.path} (${x.reason})`} onClick=${() => setIncludes([...includes, x.path])}>
                  <${Icon} name="plus" size=${12} />${tail2(x.path)}
                </button>`
              )}
          </div>
        </div>
      <//>

      ${!editing &&
      html`<${Field} label="Ambientes" hint="Os nomes das seções do appserver.ini. Ler o ini preenche sozinho (e a porta, se estiver vazia).">
        <div class="col" style="gap:6px">
          ${envs.length > 0 &&
          html`<div class="row wrap">
            ${envs.map((e) => html`<span class="chip" key=${e}>${e}<${IconButton} icon="x" title="Tirar" size=${12} onClick=${() => setEnvs(envs.filter((x) => x !== e))} /></span>`)}
          </div>`}
          <div class="row">
            <input class="input" style="flex:1" value=${envText} placeholder="Nome do ambiente e Enter" onInput=${(e) => setEnvText(e.target.value)}
              onKeyDown=${(e) => e.key === 'Enter' && (e.preventDefault(), addEnvText())} />
            <${Button} size="sm" icon="file-text" onClick=${readIni}>Ler appserver.ini…<//>
          </div>
          ${ini &&
          (ini.error
            ? html`<div class="small danger">${ini.error}</div>`
            : html`<div class="small muted">
                ${basename(ini.file)}: ${plural(ini.environments.length, 'ambiente')}${ini.tcpPort ? `, porta ${ini.tcpPort}` : ''}
                ${ini.tcpPort && port && Number(port) !== ini.tcpPort ? html` · <span class="warn">diferente da porta informada</span>` : ''}
              </div>`)}
        </div>
      <//>`}
      <${Switch}
        on=${monitorOnly}
        onChange=${setMonitorOnlyField}
        label="Só monitorar"
        hint="Produção que não se compila daqui: o TDS bloqueia compilar, aplicar pacote e alterar o RPO neste servidor. Monitor e consultas funcionam."
      />
      ${error && html`<${Banner} tone="danger" title="Não salvou">${error}<//>`}
    </div>
    <div class="dialog-f">
      <button class="btn" onClick=${() => close(false)}>Cancelar</button>
      <${Button} variant="primary" icon="check" disabled=${!valid} onClick=${save}>${editing ? 'Salvar' : 'Cadastrar'}<//>
    </div>`
}
