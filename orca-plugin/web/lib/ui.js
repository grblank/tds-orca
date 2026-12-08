// Componentes do painel: botões que mostram o próprio andamento, seções, árvore, menu de contexto,
// diálogos e avisos flutuantes (presos à janela, visíveis mesmo com a tela rolada).
import { html, useEffect, useLayoutEffect, useRef, useState } from '../vendor/preact-htm.js'
import { Icon, Spinner } from './icons.js'
import { set, state, tierOf } from './store.js'
import { pick } from './bridge.js'

export { Icon, Spinner }
export const cx = (...a) => a.filter(Boolean).join(' ')

// ---------------------------------------------------------------- camadas (menus, diálogos, avisos)

const layer = { menu: null, dialogs: [], toasts: [] }
const layerListeners = new Set()
const bumpLayer = () => layerListeners.forEach((l) => l())
let toastSeq = 0

/** Aviso flutuante. tone: ok | danger | warn | info. Erros ficam até a pessoa fechar. */
export function toast({ tone = 'info', title, message, actions, timeout }) {
  const id = ++toastSeq
  layer.toasts = [...layer.toasts.slice(-3), { id, tone, title, message, actions }]
  bumpLayer()
  const ms = timeout ?? (tone === 'danger' ? 0 : tone === 'warn' ? 9000 : 4500)
  if (ms) setTimeout(() => closeToast(id), ms)
  return id
}
export function closeToast(id) {
  layer.toasts = layer.toasts.filter((t) => t.id !== id)
  bumpLayer()
}

/** Mostra o erro de uma operação do jeito que a pessoa entende. */
export function toastError(e, title) {
  const code = e?.code
  if (code === 'not_connected') {
    return toast({
      tone: 'warn',
      title: 'Sem conexão',
      message: 'Conecte-se a um ambiente na aba Servidores.',
      actions: [{ label: 'Ir para Servidores', onClick: () => set({ tab: 'servers' }) }]
    })
  }
  if (code === 'denied') return toast({ tone: 'warn', title: title ?? 'Não permitido', message: e.message })
  if (code === 'busy') return toast({ tone: 'warn', title: 'Aguarde', message: e.message })
  return toast({ tone: 'danger', title: title ?? 'Não deu certo', message: e?.message ?? String(e) })
}

/** Roda uma ação: avisa o sucesso (se `ok`) e qualquer erro. Devolve o resultado ou undefined. */
export async function act(fn, { ok, error } = {}) {
  try {
    const r = await fn()
    if (ok) toast({ tone: 'ok', title: typeof ok === 'function' ? ok(r) : ok })
    return r
  } catch (e) {
    toastError(e, error)
    return undefined
  }
}

export function openMenu(ev, items, opts = {}) {
  ev?.preventDefault?.()
  ev?.stopPropagation?.()
  const r = ev?.currentTarget?.getBoundingClientRect?.()
  const x = ev?.clientX || (r ? r.left : 20)
  const y = ev?.clientY || (r ? r.bottom + 2 : 20)
  layer.menu = { x, y, items: items.filter(Boolean), header: opts.header }
  bumpLayer()
}
export function closeMenu() {
  if (!layer.menu) return
  layer.menu = null
  bumpLayer()
}

/** Abre um diálogo. `render(close)` desenha o conteúdo; close(valor) resolve a promessa. */
export function dialog(render, opts = {}) {
  return new Promise((resolve) => {
    const d = { id: ++toastSeq, render, opts, close: undefined }
    d.close = (v) => {
      layer.dialogs = layer.dialogs.filter((x) => x !== d)
      bumpLayer()
      resolve(v)
    }
    layer.dialogs = [...layer.dialogs, d]
    bumpLayer()
  })
}

/**
 * Confirmação. `typeToConfirm`: a pessoa precisa digitar esse texto (produção, parar servidor).
 * Devolve true/false.
 */
export function confirmDialog({ title, message, details, confirm = 'Confirmar', tone = 'primary', icon, typeToConfirm }) {
  return dialog((close) => html`<${ConfirmBody} ...${{ title, message, details, confirm, tone, icon, typeToConfirm, close }} />`)
}
function ConfirmBody({ title, message, details, confirm, tone, icon, typeToConfirm, close }) {
  const [typed, setTyped] = useState('')
  const ok = !typeToConfirm || typed.trim() === typeToConfirm
  return html`
    <${DialogHead} title=${title} icon=${icon ?? (tone === 'danger' ? 'alert' : 'info')} tone=${tone === 'danger' ? 'danger' : tone === 'warn' ? 'warn' : ''} />
    <div class="dialog-b">
      ${message && html`<div>${message}</div>`}
      ${details}
      ${typeToConfirm &&
      html`<div class="field">
        <label>Digite <span class="mono">${typeToConfirm}</span> para confirmar</label>
        <input class="input" autofocus value=${typed} onInput=${(e) => setTyped(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && ok && close(true)} />
      </div>`}
    </div>
    <div class="dialog-f">
      <button class="btn" onClick=${() => close(false)}>Cancelar</button>
      <button class="btn ${tone === 'danger' ? 'danger' : tone === 'warn' ? 'warn' : 'primary'}" disabled=${!ok} onClick=${() => close(true)} autofocus=${!typeToConfirm}>
        ${confirm}
      </button>
    </div>
  `
}

/** Pede um texto. Devolve a string ou null. */
export function promptDialog({ title, label, hint, value = '', placeholder, confirm = 'OK', multiline, icon, mono }) {
  return dialog((close) => html`<${PromptBody} ...${{ title, label, hint, value, placeholder, confirm, multiline, icon, mono, close }} />`)
}
function PromptBody({ title, label, hint, value, placeholder, confirm, multiline, icon, mono, close }) {
  const [v, setV] = useState(value)
  const submit = () => v.trim() && close(v.trim())
  return html`
    <${DialogHead} title=${title} icon=${icon} />
    <div class="dialog-b">
      <div class="field">
        ${label && html`<label>${label}</label>`}
        ${multiline
          ? html`<textarea class="input" rows="4" autofocus placeholder=${placeholder} value=${v} onInput=${(e) => setV(e.target.value)}
              onKeyDown=${(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && submit()}></textarea>`
          : html`<input class=${cx('input', mono && 'mono')} autofocus placeholder=${placeholder} value=${v} onInput=${(e) => setV(e.target.value)}
              onKeyDown=${(e) => e.key === 'Enter' && submit()} />`}
        ${hint && html`<div class="hint">${hint}</div>`}
      </div>
    </div>
    <div class="dialog-f">
      <button class="btn" onClick=${() => close(null)}>Cancelar</button>
      <button class="btn primary" disabled=${!v.trim()} onClick=${submit}>${confirm}</button>
    </div>
  `
}

export function DialogHead({ title, icon, tone, sub }) {
  return html`<div class="dialog-h">
    ${icon && html`<div class=${cx('ico', tone)}><${Icon} name=${icon} size=${16} /></div>`}
    <div class="grow">
      <div class="t">${title}</div>
      ${sub && html`<div class="muted small">${sub}</div>`}
    </div>
  </div>`
}

/** Desenha menus, diálogos e avisos. Fica uma vez na raiz. */
export function Layers() {
  const [, bump] = useState(0)
  useEffect(() => {
    const l = () => bump((n) => n + 1)
    layerListeners.add(l)
    return () => layerListeners.delete(l)
  }, [])
  const top = layer.dialogs[layer.dialogs.length - 1]
  const topId = top?.id
  useEffect(() => {
    // autofocus só vale no carregamento da página: foca o campo certo do diálogo que acabou de abrir.
    if (!topId) return
    const all = document.querySelectorAll('.overlay')
    const box = all[all.length - 1]
    const el = box?.querySelector('[autofocus]') ?? box?.querySelector('.dialog-f .btn:last-child')
    el?.focus?.()
  }, [topId])
  useEffect(() => {
    if (!top && !layer.menu) return
    const k = (e) => {
      if (e.key !== 'Escape') return
      if (layer.menu) closeMenu()
      else if (top && !top.opts.sticky) top.close(undefined)
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })
  return html`
    ${layer.dialogs.map(
      (d) => html`<div class="overlay" key=${d.id} onMouseDown=${(e) => e.target === e.currentTarget && !d.opts.sticky && d.close(undefined)}>
        <div class=${cx('dialog', d.opts.wide && 'wide')} role="dialog" aria-modal="true">${d.render(d.close)}</div>
      </div>`
    )}
    ${layer.menu && html`<${MenuView} menu=${layer.menu} />`}
    <div class="toasts" aria-live="polite">
      ${layer.toasts.map(
        (t) => html`<div class=${cx('toast', t.tone)} key=${t.id}>
          <${Icon} name=${{ ok: 'check-circle', danger: 'x-circle', warn: 'alert', info: 'info' }[t.tone] ?? 'info'} size=${16} />
          <div class="grow">
            ${t.title && html`<div class="t">${t.title}</div>`}
            ${t.message && html`<div class=${t.title ? 'muted' : ''} style="white-space:pre-wrap;overflow-wrap:anywhere">${t.message}</div>`}
            ${t.actions?.length > 0 &&
            html`<div class="acts">
              ${t.actions.map(
                (a) => html`<button class="btn sm" onClick=${() => {
                  closeToast(t.id)
                  a.onClick()
                }}>${a.label}</button>`
              )}
            </div>`}
          </div>
          <button class="ibtn" title="Fechar" onClick=${() => closeToast(t.id)}><${Icon} name="x" size=${14} /></button>
        </div>`
      )}
    </div>
  `
}

function MenuView({ menu }) {
  const ref = useRef(null)
  const [pos, setPos] = useState({ left: menu.x, top: menu.y })
  const [focus, setFocus] = useState(-1)
  const items = menu.items
  const actionable = items.map((it, i) => (it !== '-' && !it.header && !it.disabled ? i : -1)).filter((i) => i >= 0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const left = Math.max(6, Math.min(menu.x, window.innerWidth - r.width - 6))
    const top = menu.y + r.height > window.innerHeight - 6 ? Math.max(6, menu.y - r.height) : menu.y
    setPos({ left, top })
    el.focus()
  }, [menu])
  const run = (it) => {
    if (!it || it.disabled) return
    closeMenu()
    it.onClick?.()
  }
  const key = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const at = actionable.indexOf(focus)
      const next = e.key === 'ArrowDown' ? actionable[(at + 1) % actionable.length] : actionable[(at - 1 + actionable.length) % actionable.length]
      setFocus(next ?? -1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(items[focus])
    }
  }
  return html`<div class="menu-layer" onMouseDown=${closeMenu} onContextMenu=${(e) => (e.preventDefault(), closeMenu())}></div>
    <div class="menu" ref=${ref} tabindex="-1" style=${{ left: pos.left + 'px', top: pos.top + 'px' }} onKeyDown=${key} role="menu">
      ${menu.header && html`<div class="mhead trunc">${menu.header}</div>`}
      ${items.map((it, i) =>
        it === '-'
          ? html`<div class="msep" key=${i}></div>`
          : it.header
            ? html`<div class="mhead" key=${i}>${it.header}</div>`
            : html`<div
                key=${i}
                role="menuitem"
                class=${cx('mi', it.danger && 'danger', it.disabled && 'disabled', focus === i && 'focus')}
                title=${it.title}
                onMouseEnter=${() => setFocus(i)}
                onClick=${() => run(it)}
              >
                <${Icon} name=${it.icon ?? 'chevron-right'} size=${15} />
                <span class="grow trunc">${it.label}</span>
                ${it.checked && html`<${Icon} name="check" size=${14} />`}
                ${it.shortcut && html`<span class="sc">${it.shortcut}</span>`}
              </div>`
      )}
    </div>`
}

// ---------------------------------------------------------------- botões

function useBusy(onClick) {
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => () => (alive.current = false), [])
  const click = async (e) => {
    if (busy || !onClick) return
    const r = onClick(e)
    if (r && typeof r.then === 'function') {
      setBusy(true)
      try {
        await r
      } catch (err) {
        toastError(err)
      } finally {
        if (alive.current) setBusy(false)
      }
    }
  }
  return [busy, click]
}

/** Botão que mostra o próprio andamento quando onClick devolve uma promessa. */
export function Button({ variant, size, icon, onClick, disabled, title, kbd, children, class: cls, busyLabel, type = 'button' }) {
  const [busy, click] = useBusy(onClick)
  // Enquanto um diálogo aberto por este botão está na frente, o botão não mostra andamento (ver .is-busy no CSS).
  return html`<button type=${type} class=${cx('btn', variant, size, cls, busy && 'is-busy')} disabled=${disabled || busy} title=${title} onClick=${click}>
    ${busy && html`<span class="busy-spin"><${Spinner} /></span>`}
    ${icon && html`<span class="busy-icon"><${Icon} name=${icon} size=${size === 'sm' ? 14 : 15} /></span>`}
    ${busy && busyLabel ? busyLabel : children}
    ${kbd && html`<kbd>${kbd}</kbd>`}
  </button>`
}

export function IconButton({ icon, title, onClick, disabled, danger, size = 15 }) {
  const [busy, click] = useBusy(onClick)
  return html`<button
    type="button"
    class=${cx('ibtn', danger && 'danger')}
    title=${title}
    aria-label=${title}
    disabled=${disabled || busy}
    onClick=${(e) => (e.stopPropagation(), click(e))}
  >
    ${busy ? html`<${Spinner} size=${size - 1} />` : html`<${Icon} name=${icon} size=${size} />`}
  </button>`
}

// ---------------------------------------------------------------- pequenos

export const Badge = ({ tone, children, title, icon }) =>
  html`<span class=${cx('badge', tone)} title=${title}>${icon && html`<${Icon} name=${icon} size=${11} stroke=${2.4} />`}${children}</span>`

export function TierBadge({ tier, short }) {
  const t = tierOf(tier)
  return html`<${Badge} tone=${t.tone} title=${tier ? `Ambiente de ${t.label.toLowerCase()}` : 'Sem tipo: tratado como produção'}>
    ${short ? t.label.slice(0, 4) + (t.label.length > 4 ? '.' : '') : t.label}
  <//>`
}

/** Servidor marcado "só monitorar" (produção que não se compila daqui). */
export function MonitorBadge({ title }) {
  return html`<${Badge} tone="info" icon="eye" title=${title ?? 'Só monitorar: compilar, aplicar pacote e alterar o RPO ficam bloqueados'}>só monitorar<//>`
}

/** Antes de pedir ao daemon algo que ele recusaria num servidor "só monitorar": avisa e não pede. */
export function monitorOnlyBlocked(what) {
  const s = state.session
  if (!s?.monitorOnly) return false
  toast({ tone: 'warn', title: `${s.serverName} é só para monitorar`, message: `${what} fica bloqueado neste servidor. Conecte-se a um ambiente de desenvolvimento ou homologação.` })
  return true
}

/** Aviso no topo das abas de Fontes, Pacotes e RPO quando a conexão é "só monitorar". */
export function MonitorOnlyBanner({ what }) {
  const s = state.session
  if (!s?.monitorOnly) return null
  return html`<${Banner}
    tone="info"
    icon="eye"
    title=${`${s.serverName} é só para monitorar`}
    actions=${html`<${Button} size="sm" icon="users" onClick=${() => set({ tab: 'monitor' })}>Abrir o Monitor<//>`}
  >
    ${what} fica bloqueado nesta conexão (vale para você e para agentes). Consultas continuam.
  <//>`
}

export function Banner({ tone = 'info', icon, title, children, actions }) {
  return html`<div class=${cx('banner', tone)}>
    <${Icon} name=${icon ?? { warn: 'alert', danger: 'x-circle', ok: 'check-circle', info: 'info' }[tone]} size=${16} class=${tone} />
    <div class="grow">
      ${title && html`<div class="title">${title}</div>`}
      ${children && html`<div class="muted">${children}</div>`}
      ${actions && html`<div class="row wrap" style="margin-top:8px">${actions}</div>`}
    </div>
  </div>`
}

export function Empty({ icon = 'info', title, children, actions }) {
  return html`<div class="empty">
    <div class="ico"><${Icon} name=${icon} size=${22} /></div>
    ${title && html`<div class="t">${title}</div>`}
    ${children && html`<p>${children}</p>`}
    ${actions && html`<div class="row wrap" style="justify-content:center;margin-top:6px">${actions}</div>`}
  </div>`
}

const sectionKey = (id) => `tds.section.${id}`
function remembered(id, fallback) {
  try {
    const v = localStorage.getItem(sectionKey(id))
    return v === null ? fallback : v === '1'
  } catch {
    return fallback
  }
}

/** Seção recolhível, como as do explorer do VS Code. Lembra se ficou aberta. */
export function Section({ id, title, count, actions, open: initial = true, children }) {
  const [open, setOpen] = useState(() => remembered(id, initial))
  const toggle = () => {
    setOpen(!open)
    try {
      localStorage.setItem(sectionKey(id), open ? '0' : '1')
    } catch {
      /* sem armazenamento: só não lembra */
    }
  }
  return html`<div class=${cx('section', !open && 'closed')}>
    <div class="section-h" onClick=${toggle} role="button" aria-expanded=${open}>
      <${Icon} name="chevron-down" size=${14} class="chev" />
      <span class="trunc">${title}</span>
      ${count != null && count !== false && html`<span class="count">${count}</span>`}
      ${actions && html`<span class="acts" onClick=${(e) => e.stopPropagation()}>${actions}</span>`}
    </div>
    ${open && html`<div class="section-b">${children}</div>`}
  </div>`
}

export function Field({ label, hint, children, error }) {
  return html`<div class="field">
    ${label && html`<label>${label}</label>`}
    ${children}
    ${error ? html`<div class="hint danger">${error}</div>` : hint && html`<div class="hint">${hint}</div>`}
  </div>`
}

export function Switch({ on, onChange, label, hint, disabled }) {
  return html`<label class=${cx('switch', on && 'on')} style=${disabled ? 'opacity:.5' : ''} onClick=${(e) => (e.preventDefault(), !disabled && onChange(!on))}>
    <span class="knob" role="switch" aria-checked=${on}></span>
    <span>
      <span>${label}</span>
      ${hint && html`<div class="muted xs">${hint}</div>`}
    </span>
  </label>`
}

export function Segmented({ options, value, onChange, disabled, full, cols }) {
  return html`<div class=${full || cols ? 'seg full' : 'seg'} style=${cols ? { gridTemplateColumns: `repeat(${cols}, 1fr)` } : undefined} role="radiogroup">
    ${options.map(
      (o) => html`<button
        type="button"
        key=${String(o.value)}
        class=${value === o.value ? 'on' : ''}
        title=${o.title}
        disabled=${disabled}
        role="radio"
        aria-checked=${value === o.value}
        onClick=${() => value !== o.value && onChange(o.value)}
      >
        ${o.icon && html`<${Icon} name=${o.icon} size=${13} />`}${o.label}
      </button>`
    )}
  </div>`
}

export function SearchInput({ value, onInput, placeholder = 'Buscar', autofocus }) {
  return html`<div class="input-icon">
    <${Icon} name="search" size=${14} />
    <input class="input" type="search" placeholder=${placeholder} value=${value} autofocus=${autofocus} onInput=${(e) => onInput(e.target.value)} />
  </div>`
}

export function KV({ rows }) {
  return html`<div class="kv">
    ${rows.filter(Boolean).map(([k, v]) => html`<div class="k">${k}</div><div class="v">${v ?? '—'}</div>`)}
  </div>`
}

// ---------------------------------------------------------------- árvore

/**
 * Árvore plana: cada linha já vem com a profundidade. Teclado: setas, Enter (ação padrão), espaço
 * (marca), Shift/Ctrl para vários. A tela decide o que fazer em onActivate/onContext.
 */
export function Tree({ rows, selection, focusKey, onSelect, onToggle, onActivate, onContext, label }) {
  const ref = useRef(null)
  const keys = rows.map((r) => r.key)
  const focusIdx = Math.max(0, keys.indexOf(focusKey))
  const key = (e) => {
    const row = rows[focusIdx]
    if (!row) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = rows[Math.min(rows.length - 1, Math.max(0, focusIdx + (e.key === 'ArrowDown' ? 1 : -1)))]
      onSelect(next.key, { shiftKey: e.shiftKey, ctrlKey: false, metaKey: false, keyboard: true })
    } else if (e.key === 'ArrowRight' && row.expandable && !row.expanded) {
      e.preventDefault()
      onToggle?.(row.key)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (row.expandable && row.expanded) onToggle?.(row.key)
      else if (row.parent) onSelect(row.parent, { keyboard: true })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      onActivate?.(row.key)
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      const el = ref.current?.querySelector(`[data-key="${CSS.escape(row.key)}"]`)
      const r = el?.getBoundingClientRect()
      onContext?.(row.key, { clientX: (r?.left ?? 0) + 24, clientY: r?.bottom ?? 0, preventDefault() {}, stopPropagation() {} })
    }
  }
  useEffect(() => {
    const el = ref.current?.querySelector('.trow.focus')
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [focusKey])
  return html`<div class="tree" tabindex="0" ref=${ref} onKeyDown=${key} role="tree" aria-label=${label} aria-multiselectable="true">
    ${rows.map(
      (r) => html`<div
        key=${r.key}
        data-key=${r.key}
        role="treeitem"
        aria-expanded=${r.expandable ? r.expanded : undefined}
        aria-selected=${selection.has(r.key)}
        class=${cx('trow', selection.has(r.key) && 'sel', r.key === focusKey && 'focus', r.dim && 'dim')}
        style=${{ paddingLeft: 4 + r.depth * 14 + 'px' }}
        title=${r.title}
        onClick=${(e) => {
          onSelect(r.key, e)
          if (r.expandable && !e.shiftKey && !e.ctrlKey && !e.metaKey && r.toggleOnClick !== false) onToggle?.(r.key)
        }}
        onDblClick=${() => onActivate?.(r.key)}
        onContextMenu=${(e) => {
          if (!selection.has(r.key)) onSelect(r.key, {})
          onContext?.(r.key, e)
        }}
      >
        <span class="tw" onClick=${(e) => {
          if (!r.expandable) return
          e.stopPropagation()
          onToggle?.(r.key)
        }}>${r.expandable ? (r.loading ? html`<${Spinner} size=${12} />` : html`<${Icon} name=${r.expanded ? 'chevron-down' : 'chevron-right'} size=${14} />`) : null}</span>
        ${r.icon && html`<span class=${cx('ti', r.iconClass)}><${Icon} name=${r.icon} size=${15} /></span>`}
        <span class="tl">${r.label}</span>
        ${r.desc && html`<span class="td">${r.desc}</span>`}
        <span class="tb">
          ${r.badges}
          ${r.actions && html`<span class="tacts">${r.actions}</span>`}
        </span>
      </div>`
    )}
  </div>`
}

/** Seleção ao estilo explorer: clique escolhe um, Ctrl/Cmd soma, Shift estende a partir da âncora. */
export function nextSelection(sel, anchor, key, e, order) {
  if (e?.shiftKey && anchor && order.includes(anchor)) {
    const [a, b] = [order.indexOf(anchor), order.indexOf(key)].sort((x, y) => x - y)
    return { sel: new Set(order.slice(a, b + 1)), anchor }
  }
  if (e?.ctrlKey || e?.metaKey) {
    const s = new Set(sel)
    s.has(key) ? s.delete(key) : s.add(key)
    return { sel: s, anchor: key }
  }
  return { sel: new Set([key]), anchor: key }
}

// ---------------------------------------------------------------- escolher arquivos e pastas

/**
 * Abre o diálogo de arquivos do sistema (pelo worker). Sem diálogo na máquina, pede para colar o caminho.
 * Devolve a lista de caminhos ([] se a pessoa cancelou).
 */
export async function choose({ kind, multiple = false, title, purpose }) {
  let r
  try {
    r = await pick({ kind, multiple, title, purpose })
  } catch (e) {
    r = { paths: [], unavailable: true, message: String(e?.message ?? e) }
  }
  if (r.error) toast({ tone: 'danger', title: 'O diálogo de arquivos falhou', message: r.error })
  if (!r.unavailable) return r.paths
  const typed = await promptDialog({
    title,
    icon: kind === 'folder' ? 'folder' : 'file',
    label: kind === 'folder' ? 'Caminho da pasta' : multiple ? 'Caminhos (um por linha)' : 'Caminho do arquivo',
    hint: r.message,
    multiline: multiple,
    mono: true,
    confirm: 'Usar'
  })
  return typed ? typed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : []
}
