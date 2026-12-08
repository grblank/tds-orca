// Pacotes: escolher no diálogo do sistema, ver o conteúdo, validar e aplicar na ordem da lista.
import { html, useState } from '../vendor/preact-htm.js'
import { fsStat, tds, tdsLong } from '../lib/bridge.js'
import { basename, dirname, fmtDate, fmtSize, plural, set, shortPath, state, tierOf } from '../lib/store.js'
import { Banner, Button, choose, confirmDialog, cx, Empty, Icon, IconButton, MonitorOnlyBanner, monitorOnlyBlocked, openMenu, Section, toast, toastError } from '../lib/ui.js'

const patches = () => state.patches ?? []
const update = (path, patch) => set({ patches: patches().map((p) => (p.path === path ? { ...p, ...patch } : p)) })
const isProdLike = () => !state.session?.tier || state.session.tier === 'production'

async function addPatches() {
  const paths = await choose({ kind: 'file', multiple: true, title: 'Pacotes para aplicar', purpose: 'patches' })
  const fresh = paths.filter((p) => !patches().some((x) => x.path === p))
  if (!fresh.length) return
  set({ patches: [...patches(), ...fresh.map((path) => ({ path, status: null }))] })
  const info = await fsStat(fresh).catch(() => [])
  for (const i of info) update(i.path, { size: i.size, mtime: i.mtime, missing: !i.exists })
}

function move(path, delta) {
  const list = [...patches()]
  const i = list.findIndex((p) => p.path === path)
  const j = i + delta
  if (i < 0 || j < 0 || j >= list.length) return
  ;[list[i], list[j]] = [list[j], list[i]]
  set({ patches: list })
}
const remove = (path) => set({ patches: patches().filter((p) => p.path !== path) })

async function inspect(p) {
  if (!state.session) return toastError({ code: 'not_connected' })
  if (p.info) return update(p.path, { open: !p.open })
  update(p.path, { loadingInfo: true, open: true })
  try {
    const info = await tds('patch.info', { file: p.path })
    update(p.path, { info: Array.isArray(info) ? info : [], loadingInfo: false })
  } catch (e) {
    update(p.path, { loadingInfo: false, open: false })
    toastError(e, `Não leu ${basename(p.path)}`)
  }
}

async function validate(list) {
  if (!state.session) return toastError({ code: 'not_connected' })
  for (const p of list) {
    update(p.path, { status: 'validating', message: '' })
    try {
      const r = await tdsLong('patch.validate', { file: p.path })
      const older = r?.patchValidates ?? []
      if (r?.error) update(p.path, { status: 'invalid', message: r.message || `erro ${r.errorCode ?? ''}`.trim(), older })
      else if (older.length) update(p.path, { status: 'older', message: `${plural(older.length, 'fonte')} do pacote mais antigo(s) que o RPO`, older })
      else update(p.path, { status: 'valid', message: 'Pode aplicar', older: [] })
    } catch (e) {
      update(p.path, { status: 'invalid', message: e.message })
      if (e.code === 'not_connected' || e.code === 'denied') return toastError(e)
    }
  }
}

async function apply(opts) {
  const s = state.session
  if (!s) return toastError({ code: 'not_connected' })
  if (monitorOnlyBlocked('Aplicar pacote')) return
  const list = patches().filter((p) => !p.missing)
  if (!list.length) return
  const ok = await confirmDialog({
    title: `Aplicar ${plural(list.length, 'pacote')}?`,
    tone: isProdLike() ? 'danger' : 'warn',
    icon: 'package',
    message: html`No RPO de <b>${s.serverName} / ${s.environment}</b> (${tierOf(s.tier).label.toLowerCase()}), nesta ordem:`,
    details: html`<ol class="small mono" style="margin:0;padding-left:20px;max-height:140px;overflow:auto">
        ${list.map((p) => html`<li class="trunc">${basename(p.path)}</li>`)}
      </ol>
      ${opts.applyOld && html`<div class="small warn">Inclui fontes mais antigos que os do RPO.</div>`}`,
    typeToConfirm: isProdLike() ? s.environment : undefined,
    confirm: 'Aplicar'
  })
  if (!ok) return
  for (const p of list) update(p.path, { status: 'applying', message: '' })
  try {
    const r = await tdsLong('patch.apply', { files: list.map((p) => p.path), applyOld: opts.applyOld, continueOnError: opts.continueOnError })
    const done = new Map((r?.results ?? []).map((x) => [x.file, x]))
    for (const p of list) {
      const x = done.get(p.path)
      update(p.path, x ? { status: x.ok ? 'applied' : 'failed', message: x.message || (x.ok ? 'Aplicado' : `erro ${x.errorCode ?? ''}`) } : { status: 'skipped', message: 'Não aplicado (parou no erro anterior)' })
    }
    if (r?.ok) toast({ tone: 'ok', title: `${plural(list.length, 'pacote aplicado', 'pacotes aplicados')}` })
    else toast({ tone: 'danger', title: 'Um pacote falhou', message: (r?.results ?? []).find((x) => !x.ok)?.message })
  } catch (e) {
    for (const p of list) if (patches().find((x) => x.path === p.path)?.status === 'applying') update(p.path, { status: null })
    toastError(e, 'Não aplicou')
  }
}

const STATUS = {
  validating: ['loader', 'info', 'Validando…'],
  applying: ['loader', 'info', 'Aplicando…'],
  valid: ['check-circle', 'ok'],
  older: ['alert', 'warn'],
  invalid: ['x-circle', 'danger'],
  applied: ['check-circle', 'ok'],
  failed: ['x-circle', 'danger'],
  skipped: ['info', 'muted']
}

export function PatchesView() {
  const list = patches()
  const [applyOld, setApplyOld] = useState(false)
  const [continueOnError, setContinueOnError] = useState(false)
  const busy = list.some((p) => p.status === 'validating' || p.status === 'applying')
  const s = state.session

  if (!list.length) {
    return html`<div class="view">
      <${Empty}
        icon="package"
        title="Aplicar pacotes"
        actions=${html`<${Button} variant="primary" size="lg" icon="folder-open" onClick=${addPatches}>Escolher pacotes…<//>`}
      >
        Escolha um ou mais .ptm, .upd ou .zip na janela de arquivos do sistema. Antes de aplicar dá para ver o conteúdo e validar
        contra o RPO.
      <//>
      ${!s && html`<${Banner} tone="info">Para validar e aplicar, conecte-se ao ambiente na aba Servidores.<//>`}
      <${MonitorOnlyBanner} what="Aplicar pacote" />
    </div>`
  }

  return html`<div class="view" style="padding-bottom:0;display:flex;flex-direction:column">
    <div style="flex:1">
      ${!s
        ? html`<${Banner} tone="info" title="Sem conexão">Conecte-se ao ambiente onde os pacotes vão entrar.<//>`
        : s.monitorOnly
        ? html`<${MonitorOnlyBanner} what="Aplicar pacote" />`
        : html`<${Banner} tone=${isProdLike() ? 'danger' : 'info'} icon="database" title=${`Destino: ${s.serverName} / ${s.environment}`}>
            ${tierOf(s.tier).label}${isProdLike() ? ': aplicar vai pedir o nome do ambiente para confirmar.' : '.'}
          <//>`}
      <${Section}
        id="patch-list"
        title="Na ordem em que serão aplicados"
        count=${list.length}
        actions=${html`<${IconButton} icon="plus" title="Adicionar pacotes" onClick=${addPatches} />
          <${IconButton} icon="trash" title="Limpar a lista" disabled=${busy} onClick=${() => set({ patches: [] })} />`}
      >
        ${list.map((p, i) => html`<${PatchItem} key=${p.path} p=${p} i=${i} n=${list.length} busy=${busy} />`)}
        <div style="padding:8px 12px 0">
          <${Button} size="sm" icon="plus" onClick=${addPatches}>Adicionar mais…<//>
        </div>
      <//>
      <div class="pad col" style="gap:8px">
        <label class="check">
          <input type="checkbox" checked=${applyOld} onChange=${(e) => setApplyOld(e.target.checked)} />
          <span>Aplicar mesmo com fontes mais antigos que os do RPO<div class="muted xs">O “applyOld” do TDS. Deixe desligado se não souber.</div></span>
        </label>
        <label class="check">
          <input type="checkbox" checked=${continueOnError} onChange=${(e) => setContinueOnError(e.target.checked)} />
          <span>Continuar se um pacote falhar</span>
        </label>
      </div>
    </div>
    <div class="actionbar">
      <${Button} icon="check" disabled=${!s || busy} onClick=${() => validate(patches().filter((p) => !p.missing))}>Validar<//>
      <span class="spacer"></span>
      <${Button} variant=${isProdLike() ? 'danger' : 'primary'} icon="upload" disabled=${!s || busy || !!s?.monitorOnly} onClick=${() => apply({ applyOld, continueOnError })}>
        Aplicar ${plural(list.filter((p) => !p.missing).length, 'pacote')}
      <//>
    </div>
  </div>`
}

function PatchItem({ p, i, n, busy }) {
  const st = STATUS[p.status]
  const [filter, setFilter] = useState('')
  const info = (p.info ?? []).filter((x) => !filter || String(x.name).toLowerCase().includes(filter.toLowerCase()))
  const menu = (e) =>
    openMenu(
      e,
      [
        { label: p.open ? 'Esconder o conteúdo' : 'Ver o conteúdo', icon: 'eye', onClick: () => inspect(p) },
        { label: 'Validar este', icon: 'check', disabled: busy, onClick: () => validate([p]) },
        '-',
        { label: 'Subir', icon: 'arrow-up', disabled: i === 0 || busy, onClick: () => move(p.path, -1) },
        { label: 'Descer', icon: 'arrow-down', disabled: i === n - 1 || busy, onClick: () => move(p.path, 1) },
        '-',
        { label: 'Tirar da lista', icon: 'x', disabled: busy, onClick: () => remove(p.path) }
      ],
      { header: basename(p.path) }
    )
  return html`<div style="border-bottom:1px solid var(--border)">
    <div class="list-row" style="align-items:flex-start;padding-top:7px;padding-bottom:7px" onContextMenu=${menu}>
      <span class="muted small" style="width:16px;text-align:right;margin-top:1px">${i + 1}</span>
      <${Icon} name="package" size=${16} class=${p.missing ? 'danger' : 'info'} />
      <div class="grow">
        <div class="trunc" style="font-weight:600" title=${p.path}>${basename(p.path)}</div>
        <div class="muted xs trunc">
          ${p.missing ? html`<span class="danger">arquivo não encontrado</span>` : html`${fmtSize(p.size)}${p.mtime ? ` · ${fmtDate(p.mtime)}` : ''}`} · ${shortPath(dirname(p.path))}
        </div>
        ${st &&
        html`<div class="status-line" style="margin-top:3px">
          <${Icon} name=${st[0]} size=${13} class=${cx(st[1], st[0] === 'loader' && 'spin')} />
          <span class=${st[1]}>${p.message || st[2] || ''}</span>
          ${p.older?.length > 0 && html`<a href="#" class="small" onClick=${(e) => (e.preventDefault(), update(p.path, { showOlder: !p.showOlder }))}>${p.showOlder ? 'esconder' : 'ver'}</a>`}
        </div>`}
      </div>
      <div class="row" style="gap:0">
        <${IconButton} icon="eye" title="Ver o conteúdo" onClick=${() => inspect(p)} />
        <${IconButton} icon="more" title="Mais" onClick=${menu} />
      </div>
    </div>
    ${p.showOlder &&
    p.older?.length > 0 &&
    html`<div class="tbl-wrap" style="margin:0 12px 8px;max-height:200px">
      <table class="tbl">
        <thead><tr><th>Fonte</th><th>No pacote</th><th>No RPO</th></tr></thead>
        <tbody>${p.older.map((o) => html`<tr><td class="mono">${o.file}</td><td>${o.datePatch}</td><td>${o.dateRpo}</td></tr>`)}</tbody>
      </table>
    </div>`}
    ${p.open &&
    html`<div style="margin:0 12px 10px">
      ${p.loadingInfo
        ? html`<div class="muted small"><${Icon} name="loader" size=${13} class="spin" /> Lendo o pacote…</div>`
        : html`<div class="row" style="margin-bottom:6px">
              <span class="small muted grow">${plural(p.info?.length ?? 0, 'programa')}</span>
              ${(p.info?.length ?? 0) > 15 &&
              html`<input class="input" style="height:26px;max-width:180px" placeholder="Filtrar" value=${filter} onInput=${(e) => setFilter(e.target.value)} />`}
            </div>
            <div class="tbl-wrap" style="max-height:260px">
              <table class="tbl">
                <thead><tr><th>Programa</th><th>Data</th><th class="num">Tamanho</th></tr></thead>
                <tbody>
                  ${info.slice(0, 500).map((x) => html`<tr><td class="mono">${x.name}</td><td>${x.date}</td><td class="num">${x.size ?? ''}</td></tr>`)}
                </tbody>
              </table>
            </div>`}
    </div>`}
  </div>`
}
