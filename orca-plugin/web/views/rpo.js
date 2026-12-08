// RPO: informações e pacotes aplicados, inspetor de objetos e funções, e a manutenção (integridade,
// revalidar, desfragmentar). O que altera o RPO pede confirmação; em produção, o nome do ambiente.
import { html, useEffect, useState } from '../vendor/preact-htm.js'
import { tds, tdsLong } from '../lib/bridge.js'
import { plural, state, tierOf } from '../lib/store.js'
import { Badge, Banner, Button, choose, confirmDialog, cx, Empty, Icon, IconButton, KV, MonitorOnlyBanner, monitorOnlyBlocked, Section, Segmented, SearchInput, toast, toastError } from '../lib/ui.js'

const isProdLike = () => !state.session?.tier || state.session.tier === 'production'
const where = () => html`<b>${state.session.serverName} / ${state.session.environment}</b> (${tierOf(state.session.tier).label.toLowerCase()})`
const PATCH_TYPE = { 1: 'Atualização', 2: 'Pacote', 3: 'Correção' }
const patchType = (t) => {
  const custom = t > 10
  const base = custom ? t - 10 : t
  return `${PATCH_TYPE[base] ?? 'Correção'}${custom ? ' (cliente)' : ''}`
}

export function RpoView() {
  if (!state.session) {
    return html`<div class="view"><${Empty} icon="database" title="Conecte-se a um ambiente">O RPO é o do ambiente conectado. Escolha um na aba Servidores.<//></div>`
  }
  return html`<div class="view">
    <${MonitorOnlyBanner} what="Apagar, revalidar e desfragmentar" />
    <${Info} key=${state.session.serverId + state.session.environment} />
    <${Inspector} key=${'i' + state.session.serverId + state.session.environment} />
    <${Maintenance} />
  </div>`
}

function Info() {
  const [info, setInfo] = useState(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(null)
  const load = async () => {
    setError('')
    try {
      setInfo(await tds('rpo.info'))
    } catch (e) {
      setError(e.message)
    }
  }
  useEffect(() => void load(), [])
  const list = [...(info?.rpoPatchs ?? [])].sort((a, b) => String(b.dateFileApplication).localeCompare(String(a.dateFileApplication)))
  return html`<${Section} id="rpo-info" title="Informações do RPO" actions=${html`<${IconButton} icon="refresh" title="Atualizar" onClick=${load} />`}>
    <div style="padding:4px 12px 8px">
      ${error && html`<div class="small danger">${error}</div>`}
      ${!info && !error && html`<div class="muted small"><${Icon} name="loader" size=${13} class="spin" /> Lendo…</div>`}
      ${info &&
      html`<${KV}
        rows=${[
          ['Ambiente', info.environment],
          ['Versão do RPO', info.rpoVersion],
          ['Gerado em', info.dateGeneration],
          ['Pacotes aplicados', String(list.length)]
        ]}
      />`}
    </div>
    ${list.length > 0 &&
    html`<div class="tbl-wrap" style="max-height:280px">
      <table class="tbl">
        <thead><tr><th>Aplicado em</th><th>Tipo</th><th>Build</th><th class="num">Programas</th></tr></thead>
        <tbody>
          ${list.slice(0, 300).map(
            (p, i) => html`<tr class="click" onClick=${() => setOpen(open === i ? null : i)} title="Ver os programas">
                <td>${String(p.dateFileApplication).replace('T', ' ').slice(0, 16)}</td>
                <td>${patchType(p.typePatch)}${p.skipOld ? html` <${Badge} tone="warn" title="Aplicado com fontes mais antigos">antigos<//>` : ''}</td>
                <td class="mono">${p.buildFileApplication}</td>
                <td class="num">${p.programsApp?.length ?? 0}</td>
              </tr>
              ${open === i &&
              html`<tr>
                <td colspan="4" style="background:var(--muted)">
                  <div class="mono small" style="max-height:160px;overflow:auto;column-width:180px">
                    ${(p.programsApp ?? []).map((x) => html`<div class="trunc" title=${x.date}>${x.name}</div>`)}
                  </div>
                </td>
              </tr>`}`
          )}
        </tbody>
      </table>
    </div>`}
  <//>`
}

function Inspector() {
  const [mode, setMode] = useState('objects')
  const [filter, setFilter] = useState('')
  const [tres, setTres] = useState(false)
  const [r, setR] = useState(null)
  const [loading, setLoading] = useState(false)
  const [sel, setSel] = useState(() => new Set())
  const load = async () => {
    setLoading(true)
    setSel(new Set())
    try {
      const res =
        mode === 'objects'
          ? await tdsLong('rpo.objects', { filter: filter.trim(), limit: 1000, includeTres: tres })
          : await tdsLong('rpo.functions', { filter: filter.trim(), limit: 1000 })
      setR({ mode, ...res })
    } catch (e) {
      toastError(e)
    } finally {
      setLoading(false)
    }
  }
  const items = r?.mode === mode ? r.items : null
  const toggle = (k) => {
    const n = new Set(sel)
    n.has(k) ? n.delete(k) : n.add(k)
    setSel(n)
  }
  const programs = [...sel]

  const del = async () => {
    if (monitorOnlyBlocked('Apagar do RPO')) return
    const ok = await confirmDialog({
      title: `Apagar ${plural(programs.length, 'programa')} do RPO?`,
      tone: 'danger',
      icon: 'trash',
      message: html`Saem do RPO de ${where()}.`,
      details: html`<div class="mono small muted" style="max-height:120px;overflow:auto">${programs.map((p) => html`<div>${p}</div>`)}</div>`,
      typeToConfirm: isProdLike() ? state.session.environment : undefined,
      confirm: 'Apagar do RPO'
    })
    if (!ok) return
    try {
      const res = await tdsLong('rpo.delete', { programs })
      toast({ tone: 'ok', title: `${plural(res?.deleted ?? programs.length, 'programa')} apagado(s)` })
      load()
    } catch (e) {
      toastError(e, 'Não apagou')
    }
  }
  const generate = async () => {
    const [dest] = await choose({ kind: 'folder', title: 'Pasta onde salvar o pacote', purpose: 'output' })
    if (!dest) return
    try {
      await tdsLong('patch.generate', { programs, dest })
      toast({ tone: 'ok', title: 'Pacote gerado', message: dest })
    } catch (e) {
      toastError(e, 'Não gerou o pacote')
    }
  }

  return html`<${Section} id="rpo-inspector" title="Inspetor" count=${items ? `${items.length}${r.total > items.length ? ` de ${r.total}` : ''}` : null}>
    <div class="col" style="padding:4px 12px 8px">
      <div class="row wrap">
        <${Segmented}
          value=${mode}
          onChange=${(m) => (setMode(m), setSel(new Set()))}
          options=${[
            { value: 'objects', label: 'Fontes', icon: 'file-code' },
            { value: 'functions', label: 'Funções', icon: 'zap' }
          ]}
        />
        ${mode === 'objects' &&
        html`<label class="check small"><input type="checkbox" checked=${tres} onChange=${(e) => setTres(e.target.checked)} /> <span>Incluir TRES</span></label>`}
      </div>
      <form class="row" onSubmit=${(e) => (e.preventDefault(), load())}>
        <div class="grow"><${SearchInput} value=${filter} onInput=${setFilter} placeholder=${mode === 'objects' ? 'Parte do nome (ex.: MATA410)' : 'Função ou fonte'} /></div>
        <${Button} variant="primary" type="submit" icon=${loading ? undefined : 'search'} disabled=${loading}>${loading ? 'Lendo…' : 'Buscar'}<//>
      </form>
      ${!items && !loading && html`<div class="muted xs">Em RPOs grandes a lista completa demora: filtre pelo nome.</div>`}
    </div>
    ${items &&
    (items.length
      ? html`<div class="tbl-wrap">
          <table class="tbl">
            <thead>
              ${mode === 'objects'
                ? html`<tr><th class="cb"></th><th>Fonte</th><th>Data</th><th>Status</th></tr>`
                : html`<tr><th>Função</th><th>Fonte</th><th class="num">Linha</th></tr>`}
            </thead>
            <tbody>
              ${mode === 'objects'
                ? items.map(
                    (o) => html`<tr class=${cx('click', sel.has(o.source) && 'sel')} onClick=${() => toggle(o.source)}>
                      <td class="cb"><input type="checkbox" checked=${sel.has(o.source)} onClick=${(e) => e.stopPropagation()} onChange=${() => toggle(o.source)} /></td>
                      <td class="mono">${o.source}</td>
                      <td>${o.date}</td>
                      <td class="muted">${o.rpoStatus}${o.sourceStatus}</td>
                    </tr>`
                  )
                : items.map((f) => html`<tr><td class="mono">${f.function}</td><td class="mono">${f.source}</td><td class="num">${f.line}</td></tr>`)}
            </tbody>
          </table>
        </div>`
      : html`<div class="muted small" style="padding:0 12px">Nada encontrado.</div>`)}
    ${programs.length > 0 &&
    html`<div class="actionbar">
      <span class="small"><b>${programs.length}</b> selecionado(s)</span>
      <span class="spacer"></span>
      <${Button} size="sm" icon="package" onClick=${generate}>Gerar pacote…<//>
      <${Button} size="sm" variant="danger" icon="trash" onClick=${del}>Apagar do RPO<//>
    </div>`}
  <//>`
}

function Maintenance() {
  const [res, setRes] = useState({})
  const [pack, setPack] = useState(false)
  const run = async (key, fn) => {
    setRes((r) => ({ ...r, [key]: { busy: true } }))
    try {
      const out = await fn()
      setRes((r) => ({ ...r, [key]: out }))
    } catch (e) {
      setRes((r) => ({ ...r, [key]: { ok: false, text: e.message } }))
    }
  }
  const integrity = () =>
    run('integrity', async () => {
      const r = await tdsLong('rpo.checkIntegrity')
      return { ok: r?.integrity !== false, text: r?.message || (r?.integrity === false ? 'RPO com problema.' : 'RPO íntegro.') }
    })
  const revalidate = async () => {
    if (monitorOnlyBlocked('Revalidar o RPO')) return
    const ok = await confirmDialog({ title: 'Revalidar o RPO?', tone: 'warn', icon: 'refresh', message: html`Recalcula as assinaturas do RPO de ${where()}.`, confirm: 'Revalidar' })
    if (ok) run('revalidate', async () => (await tdsLong('rpo.revalidate'), { ok: true, text: 'RPO revalidado.' }))
  }
  const defrag = async () => {
    if (monitorOnlyBlocked('Desfragmentar o RPO')) return
    const ok = await confirmDialog({
      title: 'Desfragmentar o RPO?',
      tone: isProdLike() ? 'danger' : 'warn',
      icon: 'layers',
      message: html`Reorganiza o RPO de ${where()}. Pode levar minutos; durante esse tempo ninguém deve compilar nem aplicar pacotes.`,
      details: pack ? html`<div class="small warn">Também compacta o histórico de pacotes aplicados.</div>` : null,
      typeToConfirm: isProdLike() ? state.session.environment : undefined,
      confirm: 'Desfragmentar'
    })
    if (ok) run('defrag', async () => (await tdsLong('rpo.defrag', { packPatchInfo: pack }), { ok: true, text: 'RPO desfragmentado.' }))
  }
  const row = (k, icon, title, hint, children) => html`<div style="padding:10px 12px;border-top:1px solid var(--border)">
    <div class="row" style="align-items:flex-start">
      <${Icon} name=${icon} size=${16} class="muted" />
      <div class="grow">
        <div style="font-weight:600">${title}</div>
        <div class="muted small">${hint}</div>
      </div>
      ${children}
    </div>
    ${res[k] &&
    html`<div class="status-line" style="margin:6px 0 0 24px">
      ${res[k].busy
        ? html`<${Icon} name="loader" size=${13} class="spin" /><span class="muted">Rodando…</span>`
        : html`<${Icon} name=${res[k].ok ? 'check-circle' : 'x-circle'} size=${13} class=${res[k].ok ? 'ok' : 'danger'} /><span>${res[k].text}</span>`}
    </div>`}
  </div>`
  const busy = (k) => !!res[k]?.busy || (k !== 'integrity' && !!state.session?.monitorOnly)
  return html`<${Section} id="rpo-maint" title="Manutenção">
    ${row('integrity', 'shield', 'Verificar integridade', 'Só leitura: confere se o RPO está íntegro.', html`<${Button} size="sm" disabled=${busy('integrity')} onClick=${integrity}>Verificar<//>`)}
    ${row('revalidate', 'refresh', 'Revalidar', 'Recalcula as assinaturas dos objetos.', html`<${Button} size="sm" disabled=${busy('revalidate')} onClick=${revalidate}>Revalidar<//>`)}
    ${row('defrag', 'layers', 'Desfragmentar', 'Diminui o RPO e acelera a carga. Demorado.', html`<${Button} size="sm" variant="warn" disabled=${busy('defrag')} onClick=${defrag}>Desfragmentar<//>`)}
    <label class="check small" style="padding:0 12px 4px 36px">
      <input type="checkbox" checked=${pack} onChange=${(e) => setPack(e.target.checked)} />
      <span>Ao desfragmentar, compactar o histórico de pacotes</span>
    </label>
    ${isProdLike() && html`<${Banner} tone="danger" icon="shield">Ambiente ${state.session.tier ? 'de produção' : 'sem tipo (tratado como produção)'}: desfragmentar e apagar pedem o nome do ambiente.<//>`}
  <//>`
}
