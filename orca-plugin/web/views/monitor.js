// Monitor: quem está conectado no AppServer, mensagem, desconectar/derrubar, bloquear novas conexões e
// parar o servidor. Mesmas operações do monitor do TDS-VSCode.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.js'
import { tds } from '../lib/bridge.js'
import { plural, state, tierOf } from '../lib/store.js'
import {
  Badge,
  Banner,
  Button,
  confirmDialog,
  cx,
  Empty,
  Icon,
  IconButton,
  KV,
  promptDialog,
  SearchInput,
  Section,
  Switch,
  toast,
  toastError
} from '../lib/ui.js'

const keyOf = (u) => `${u.threadId}|${u.computerName}|${u.username}`
const target = (u) => ({ username: u.username, computerName: u.computerName, threadId: u.threadId, server: u.server, environment: u.environment })
const who = (list) => (list.length === 1 ? `${list[0].username || 'sem usuário'} (${list[0].computerName}, thread ${list[0].threadId})` : plural(list.length, 'conexão', 'conexões'))
const memory = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n) || !n) return ''
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(0)} MB` : n > 1024 ? `${(n / 1024).toFixed(0)} KB` : `${n} B`
}

export function MonitorView() {
  if (!state.session) {
    return html`<div class="view"><${Empty} icon="users" title="Conecte-se a um servidor">O monitor mostra quem está no AppServer conectado.<//></div>`
  }
  return html`<${Monitor} key=${state.session.serverId} />`
}

function Monitor() {
  const s = state.session
  const [users, setUsers] = useState(null)
  const [locked, setLocked] = useState(null)
  const [error, setError] = useState('')
  const [auto, setAuto] = useState(false)
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(() => new Set())
  const [at, setAt] = useState(0)
  const loading = useRef(false)

  const load = async () => {
    if (loading.current) return
    loading.current = true
    try {
      const [u, st] = await Promise.all([tds('monitor.users'), tds('monitor.status').catch(() => null)])
      setUsers(Array.isArray(u) ? u : [])
      setLocked(st ? st.locked : null)
      setError('')
      setAt(Date.now())
    } catch (e) {
      setError(e.message)
    } finally {
      loading.current = false
    }
  }
  useEffect(() => void load(), [])
  useEffect(() => {
    if (!auto) return
    const t = setInterval(load, 10_000)
    return () => clearInterval(t)
  }, [auto])

  const q = query.trim().toLowerCase()
  const list = (users ?? []).filter(
    (u) => !q || [u.username, u.computerName, u.mainName, u.environment, String(u.threadId), u.remark].some((x) => String(x ?? '').toLowerCase().includes(q))
  )
  const chosen = (users ?? []).filter((u) => sel.has(keyOf(u)))
  const toggle = (u) => {
    const n = new Set(sel)
    n.has(keyOf(u)) ? n.delete(keyOf(u)) : n.add(keyOf(u))
    setSel(n)
  }
  const allOn = list.length > 0 && list.every((u) => sel.has(keyOf(u)))
  const toggleAll = () => setSel(allOn ? new Set() : new Set(list.map(keyOf)))

  const message = async (targets) => {
    const text = await promptDialog({
      title: `Mensagem para ${who(targets)}`,
      icon: 'message',
      label: 'Mensagem',
      placeholder: 'Ex.: O sistema vai reiniciar às 12h30. Salve o que estiver fazendo.',
      multiline: true,
      hint: 'Aparece na tela do SmartClient de cada um. Ctrl+Enter envia.',
      confirm: 'Enviar'
    })
    if (!text) return
    try {
      const r = await tds('monitor.message', { users: targets.map(target), message: text })
      toast({ tone: 'ok', title: `Mensagem enviada para ${plural(r?.sent ?? targets.length, 'conexão', 'conexões')}` })
    } catch (e) {
      toastError(e, 'Não enviou')
    }
  }
  const kill = async (targets, now) => {
    const ok = await confirmDialog({
      title: now ? `Derrubar ${who(targets)} agora?` : `Desconectar ${who(targets)}?`,
      tone: now ? 'danger' : 'warn',
      icon: now ? 'zap' : 'power',
      message: now
        ? 'Encerra a conexão na hora, sem esperar o programa. O que não foi salvo se perde.'
        : 'Pede ao programa que encerre (como o “Desconectar usuário” do TDS). Pode levar alguns segundos.',
      details:
        targets.length > 1
          ? html`<div class="small muted" style="max-height:120px;overflow:auto">${targets.map((u) => html`<div>${u.username || '—'} · ${u.computerName} · ${u.mainName ?? ''} · thread ${u.threadId}</div>`)}</div>`
          : null,
      confirm: now ? 'Derrubar agora' : 'Desconectar'
    })
    if (!ok) return
    try {
      const r = await tds('monitor.kill', { users: targets.map(target), now })
      toast({ tone: 'ok', title: `${plural(r?.count ?? targets.length, 'conexão', 'conexões')} ${now ? 'derrubada(s)' : 'avisada(s) para encerrar'}` })
      setSel(new Set())
      setTimeout(load, 1500)
    } catch (e) {
      toastError(e, 'Não desconectou')
    }
  }
  const setLock = async (lock) => {
    if (lock) {
      const ok = await confirmDialog({
        title: 'Bloquear novas conexões?',
        tone: 'warn',
        icon: 'lock',
        message: html`Ninguém novo entra em <b>${s.serverName}</b> até você liberar. Quem já está conectado continua.`,
        confirm: 'Bloquear'
      })
      if (!ok) return
    }
    try {
      const r = await tds('monitor.lock', { lock })
      setLocked(r.locked)
      setTimeout(load, 800)
      toast({ tone: r.locked ? 'warn' : 'ok', title: r.locked ? 'Novas conexões bloqueadas' : 'Novas conexões liberadas' })
    } catch (e) {
      toastError(e)
    }
  }

  return html`<div class="view" style="padding-bottom:0;display:flex;flex-direction:column">
    <div style="flex:1">
      <div class="pad col" style="padding-bottom:6px">
        <div class="row wrap">
          <${Button} size="sm" icon="refresh" onClick=${load}>Atualizar<//>
          <${Switch} on=${auto} onChange=${setAuto} label="A cada 10 s" />
          <span class="spacer"></span>
          ${locked === true
            ? html`<${Button} size="sm" variant="warn" icon="lock" title="Novas conexões estão bloqueadas" onClick=${() => setLock(false)}>Bloqueado · liberar<//>`
            : html`<${Button} size="sm" icon="unlock" title=${locked === false ? 'Novas conexões estão liberadas' : 'O AppServer não informou se está bloqueado'} onClick=${() => setLock(true)}>Bloquear novas<//>`}
        </div>
        ${locked && html`<${Banner} tone="warn" icon="lock" title="Novas conexões bloqueadas">Só quem já estava conectado usa o sistema.<//>`}
        <${SearchInput} value=${query} onInput=${setQuery} placeholder="Filtrar por usuário, máquina, programa…" />
      </div>
      <${Section}
        id="monitor-users"
        title=${html`Conexões${at ? html` <span style="text-transform:none;letter-spacing:0;font-weight:400">· ${new Date(at).toLocaleTimeString('pt-BR')}</span>` : ''}`}
        count=${users ? (q ? `${list.length}/${users.length}` : users.length) : null}
        actions=${users?.length > 0 && html`<${IconButton} icon="message" title="Mensagem para todos os listados" onClick=${() => message(list)} />`}
      >
        ${error && html`<${Banner} tone="danger" title="Não leu o monitor">${error}<//>`}
        ${!users && !error && html`<div class="muted small pad"><${Icon} name="loader" size=${13} class="spin" /> Lendo…</div>`}
        ${users &&
        (list.length
          ? html`<div class="tbl-wrap" style="max-height:none;border-bottom:0">
              <table class="tbl">
                <thead>
                  <tr>
                    <th class="cb"><input type="checkbox" checked=${allOn} onChange=${toggleAll} title="Marcar todos" /></th>
                    <th>Usuário</th>
                    <th>Programa</th>
                    <th class="num">Thread</th>
                    <th>Inativo</th>
                    <th class="num">Memória</th>
                  </tr>
                </thead>
                <tbody>
                  ${list.map(
                    (u) => html`<tr key=${keyOf(u)} class=${cx('click', sel.has(keyOf(u)) && 'sel')} onClick=${() => toggle(u)}
                      title=${[`Conectado às ${u.loginTime ?? '?'}`, `há ${u.elapsedTime ?? '?'}`, u.clientType && `cliente ${u.clientType}`, u.remark].filter(Boolean).join(' · ')}>
                      <td class="cb"><input type="checkbox" checked=${sel.has(keyOf(u))} onClick=${(e) => e.stopPropagation()} onChange=${() => toggle(u)} /></td>
                      <td>
                        <div style="font-weight:600">${u.username || html`<span class="muted">—</span>`}</div>
                        <div class="muted xs">${u.computerName}</div>
                      </td>
                      <td>
                        <div class="mono">${u.mainName || '—'}</div>
                        <div class="muted xs">${u.environment}</div>
                      </td>
                      <td class="num mono">${u.threadId}</td>
                      <td>${u.inactiveTime ?? ''}</td>
                      <td class="num">${memory(u.memUsed)}</td>
                    </tr>`
                  )}
                </tbody>
              </table>
            </div>`
          : html`<div class="muted small" style="padding:4px 12px">${q ? 'Ninguém com esse filtro.' : 'Ninguém conectado.'}</div>`)}
      <//>
      <${ServerInfo} />
      <${Section} id="monitor-danger" title="Parar o servidor" open=${false}>
        <div class="pad">
          <div class="row" style="align-items:flex-start">
            <${Icon} name="power" size=${16} class="danger" />
            <div class="grow">
              <div style="font-weight:600">Parar o AppServer</div>
              <div class="muted small">
                Desliga ${s.serverName} (${s.address}:${s.port}). Todos caem, inclusive você. Para religar é no servidor (serviço do
                Windows ou systemd).
              </div>
            </div>
            <${Button} size="sm" variant="danger" onClick=${stopServer}>Parar…<//>
          </div>
        </div>
      <//>
    </div>
    ${chosen.length > 0 &&
    html`<div class="actionbar">
      <span class="badge info" title=${plural(chosen.length, 'conexão marcada', 'conexões marcadas')}>${chosen.length}</span>
      <span class="spacer"></span>
      <${Button} size="sm" icon="message" onClick=${() => message(chosen)}>Mensagem<//>
      <${Button} size="sm" variant="warn" icon="power" title="Pede ao programa que encerre" onClick=${() => kill(chosen, false)}>Desconectar<//>
      <${Button} size="sm" variant="danger" icon="zap" title="Derruba na hora" onClick=${() => kill(chosen, true)}>Derrubar<//>
    </div>`}
  </div>`
}

const DETECTED = { 1: 'Protheus', 2: 'Logix' }
const detected = (n) => (n == null ? null : DETECTED[n] ?? 'TOTVS Tec')

function ServerInfo() {
  const [info, setInfo] = useState(null)
  const [error, setError] = useState('')
  const load = async () => {
    setError('')
    try {
      setInfo(await tds('server.info'))
    } catch (e) {
      setError(e.message)
    }
  }
  const si = info?.serverInformations
  const perms = si?.permissions?.text?.length ? si.permissions.text : si?.permissions?.operation ?? []
  return html`<${Section} id="monitor-info" title="Informações do servidor" open=${false} actions=${html`<${IconButton} icon="refresh" title="Ler" onClick=${load} />`}>
    <div style="padding:4px 12px 8px">
      ${error && html`<div class="small danger">${error}</div>`}
      ${!info && !error && html`<${Button} size="sm" icon="info" onClick=${load}>Ler informações<//>`}
      ${info &&
      html`<${KV}
        rows=${[
          ['Servidor', `${state.session?.address}:${state.session?.port}`],
          ['Build', state.session?.build],
          si?.server && ['Tipo detectado', [detected(si.server.serverDetectedType), detected(si.server.environmentDetectedType)].filter(Boolean).join(' · ambiente ')],
          ['Usuário', state.session?.user],
          perms.length > 0 && ['Permissões', html`<div class="row wrap" style="gap:4px">${perms.map((p) => html`<span class="badge">${p}</span>`)}</div>`],
          info.message && info.message !== 'OK' && ['Retorno', info.message]
        ]}
      />`}
    </div>
  <//>`
}

async function stopServer() {
  const s = state.session
  if (!s) return
  const ok = await confirmDialog({
    title: `Parar ${s.serverName}?`,
    tone: 'danger',
    icon: 'power',
    message: html`O AppServer <b>${s.address}:${s.port}</b> será desligado. Todas as conexões caem.
      ${s.tier !== 'development' ? html` <${Badge} tone=${tierOf(s.tier).tone}>${tierOf(s.tier).label}<//>` : ''}`,
    details: html`<div class="small muted">Agentes de IA nunca podem fazer isto, qualquer que seja a política.</div>`,
    typeToConfirm: s.serverName,
    confirm: 'Parar o AppServer'
  })
  if (!ok) return
  try {
    await tds('server.stop')
    toast({ tone: 'warn', title: `${s.serverName} parado`, message: 'A conexão foi encerrada.' })
  } catch (e) {
    toastError(e, 'Não parou')
  }
}
