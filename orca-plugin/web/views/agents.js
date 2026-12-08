// Agentes: o que agentes de IA podem fazer em cada ambiente, e o registro do que fizeram (e do que foi recusado).
import { html, useState } from '../vendor/preact-htm.js'
import { tds } from '../lib/bridge.js'
import { ACCESS, fmtTime, state } from '../lib/store.js'
import { act, Badge, Banner, confirmDialog, Icon, SearchInput, Section, Segmented, TierBadge } from '../lib/ui.js'

const ACCESS_OPTIONS = ['none', 'read', 'compile', 'admin'].map((v) => ({ value: v, label: ACCESS[v].label, title: ACCESS[v].hint }))

async function setAccess(s, env, access) {
  const e = s.environments.find((x) => x.name === env)
  const risky = (!e?.tier || e.tier === 'production') && (access === 'compile' || access === 'admin')
  if (risky) {
    const ok = await confirmDialog({
      title: `Deixar agentes ${access === 'admin' ? 'administrarem' : 'compilarem em'} ${env}?`,
      tone: 'danger',
      icon: 'bot',
      message: html`${s.name} / ${env} é ${e?.tier ? 'produção' : 'sem tipo (tratado como produção)'}. ${ACCESS[access].hint}`,
      typeToConfirm: env,
      confirm: 'Liberar'
    })
    if (!ok) return
  }
  await act(() => tds('policy.set', { server: s.id, environment: env, access }), { ok: `Agentes em ${env}: ${ACCESS[access].label.toLowerCase()}` })
}

export function AgentsView() {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const q = query.trim().toLowerCase()
  const servers = state.inventory.servers
    .filter((s) => s.environments.length)
    .filter((s) => !q || s.name.toLowerCase().includes(q) || s.environments.some((e) => e.name.toLowerCase().includes(q)))
  const sid = state.session?.serverId
  servers.sort((a, b) => (a.id === sid ? -1 : b.id === sid ? 1 : a.name.localeCompare(b.name)))

  const acts = [...(state.activity ?? [])]
    .reverse()
    .filter((a) => (filter === 'agents' ? a.caller?.kind === 'agent' : filter === 'denied' ? !a.ok : true))
    .slice(0, 200)

  return html`<div class="view">
    <${Banner} tone="info" icon="bot" title="Agentes usam a sua conexão">
      Os agentes do ORCA chegam pelas ferramentas <span class="mono">tds_*</span> e usam a sessão aberta aqui, sem senha. O que cada
      um pode fazer depende do ambiente: produção e ambientes sem tipo ficam em “Ler”. Conectar, mudar tipos e parar o servidor são
      sempre com você.
    <//>
    <${Section} id="agents-policy" title="O que agentes podem fazer">
      ${state.inventory.servers.length > 4 &&
      html`<div style="padding:2px 12px 8px"><${SearchInput} value=${query} onInput=${setQuery} placeholder="Filtrar servidores e ambientes" /></div>`}
      ${servers.map(
        (s) => html`<div key=${s.id} style="padding:4px 12px 8px">
          <div class="row small" style="margin-bottom:4px">
            <${Icon} name="server" size=${13} class=${s.id === sid ? 'ok' : 'muted'} />
            <b class="trunc">${s.name}</b>
            ${s.id === sid && html`<${Badge} tone="ok">conectado<//>`}
          </div>
          ${s.environments
            .filter((e) => !q || s.name.toLowerCase().includes(q) || e.name.toLowerCase().includes(q))
            .map(
              (e) => html`<div class="row wrap" key=${e.name} style="justify-content:space-between;padding:3px 0 3px 19px">
                <div class="row" style="min-width:140px">
                  <span class="trunc">${e.name}</span>
                  <${TierBadge} tier=${e.tier} />
                </div>
                <${Segmented} value=${e.agentAccess} options=${ACCESS_OPTIONS} onChange=${(v) => setAccess(s, e.name, v)} />
              </div>`
            )}
        </div>`
      )}
      <div class="muted xs" style="padding:2px 12px 0">
        Ler: status, inspetor, monitor. Compilar: também compilar. Administrar: também pacotes, apagar do RPO, desfragmentar e
        desconectar usuários.
      </div>
    <//>
    <${Section} id="agents-activity" title="Atividade" count=${acts.length}>
      <div style="padding:2px 12px 8px">
        <${Segmented}
          value=${filter}
          onChange=${setFilter}
          options=${[
            { value: 'all', label: 'Tudo' },
            { value: 'agents', label: 'Só agentes', icon: 'bot' },
            { value: 'denied', label: 'Recusas', icon: 'shield' }
          ]}
        />
      </div>
      ${acts.length
        ? acts.map(
            (a, i) => html`<div class="list-row" key=${i} style="align-items:flex-start" title=${a.summary}>
              <${Icon} name=${a.ok ? 'check' : 'x-circle'} size=${14} class=${a.ok ? 'ok' : 'danger'} />
              <div class="grow">
                <div class="row">
                  <span class="mono small">${a.op}</span>
                  ${callerBadge(a.caller)}
                  <span class="spacer"></span>
                  <span class="muted xs">${fmtTime(a.at)}</span>
                </div>
                ${a.summary && html`<div class=${a.ok ? 'muted small' : 'small danger'} style="overflow-wrap:anywhere">${a.summary}</div>`}
              </div>
            </div>`
          )
        : html`<div class="muted small" style="padding:2px 12px">Nada por enquanto.</div>`}
    <//>
  </div>`
}

function callerBadge(c) {
  if (c?.kind === 'agent') return html`<${Badge} tone="info" icon="bot">${c.name || 'agente'}<//>`
  if (c?.kind === 'cli') return html`<${Badge}>terminal<//>`
  return html`<${Badge}>você<//>`
}
