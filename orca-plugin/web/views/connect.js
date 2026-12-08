// Conectar e desconectar. Como no TDS-VSCode: tenta o login salvo; se o servidor pedir senha, abre o login.
import { html, useState } from '../vendor/preact-htm.js'
import { tds, TdsError } from '../lib/bridge.js'
import { findServer, set, state } from '../lib/store.js'
import { Banner, Button, DialogHead, dialog, Field, Icon, MonitorBadge, toast, toastError, TierBadge } from '../lib/ui.js'

const connectedToast = (info) => {
  const who = info.via === 'saved-login' ? `Entrou com o login salvo de ${info.user}.` : info.user ? `Usuário ${info.user}.` : ''
  // Servidor só para monitorar: vai direto ao Monitor, que é o que dá para fazer nele.
  if (info.monitorOnly) set({ tab: 'monitor' })
  toast({
    tone: 'ok',
    title: `Conectado a ${info.serverName} / ${info.environment}`,
    message: info.monitorOnly ? `${who} Só monitorar: compilar e aplicar pacotes ficam bloqueados.`.trim() : who || undefined
  })
}

export async function connect(serverId, environment) {
  const s = findServer(serverId)
  try {
    const info = await tds('session.connect', { server: serverId, environment })
    connectedToast(info)
    return true
  } catch (e) {
    if (e.code === 'needs_password') return loginDialog({ server: s, environment: e.data?.environment ?? environment, user: e.data?.user ?? '' })
    toastError(e, `Não conectou em ${s?.name ?? 'servidor'}`)
    return false
  }
}

export async function disconnect() {
  try {
    await tds('session.disconnect')
    toast({ tone: 'info', title: 'Desconectado' })
  } catch (e) {
    toastError(e)
  }
}

function loginDialog({ server, environment, user }) {
  return dialog((close) => html`<${Login} server=${server} environment=${environment} user=${user} close=${close} />`)
}

function Login({ server, environment, user: user0, close }) {
  const [user, setUser] = useState(user0 || '')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(true)
  const [advanced, setAdvanced] = useState(false)
  const [rpoToken, setRpoToken] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const env = server?.environments.find((e) => e.name === environment)
  const prod = !env?.tier || env.tier === 'production'

  const submit = async (e) => {
    e?.preventDefault?.()
    if (!user.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const info = await tds('session.connect', {
        server: server.id,
        environment,
        user: user.trim(),
        password,
        remember,
        ...(rpoToken.trim() ? { rpoToken: rpoToken.trim() } : {})
      })
      connectedToast(info)
      close(true)
    } catch (err) {
      setBusy(false)
      setError(err instanceof TdsError && err.code === 'needs_password' ? 'Usuário ou senha recusados pelo servidor.' : err.message)
    }
  }

  return html`<form onSubmit=${submit}>
    <${DialogHead} icon="key" title="Entrar no Protheus" sub=${html`${server?.name} · ${environment}`} />
    <div class="dialog-b">
      <div class="row">
        <${TierBadge} tier=${env?.tier ?? null} />
        <span class="muted small trunc">${server?.address}:${server?.port}</span>
      </div>
      ${prod && html`<div class="small muted">${env?.tier ? 'Ambiente de produção.' : 'Ambiente sem tipo: o painel trata como produção.'} Compilar ao salvar não vale aqui.</div>`}
      <${Field} label="Usuário">
        <input class="input" autofocus=${!user0} value=${user} onInput=${(e) => setUser(e.target.value)} autocomplete="username" />
      <//>
      <${Field} label="Senha">
        <input class="input" type="password" autofocus=${!!user0} value=${password} onInput=${(e) => setPassword(e.target.value)} autocomplete="current-password" />
      <//>
      <label class="check">
        <input type="checkbox" checked=${remember} onChange=${(e) => setRemember(e.target.checked)} />
        <span>Lembrar o login<div class="muted xs">Na próxima vez entra sem senha, como o TDS-VSCode. A senha não é guardada, só o token de reconexão.</div></span>
      </label>
      ${advanced
        ? html`<${Field} label="Token do RPO (opcional)" hint="Necessário para compilar fontes TOTVS (padrão) em alguns ambientes.">
            <input class="input mono" value=${rpoToken} onInput=${(e) => setRpoToken(e.target.value)} />
          <//>`
        : html`<a href="#" class="small muted" onClick=${(e) => (e.preventDefault(), setAdvanced(true))}>Token do RPO…</a>`}
      ${error && html`<${Banner} tone="danger" title=${error} />`}
    </div>
    <div class="dialog-f">
      <button type="button" class="btn" onClick=${() => close(false)}>Cancelar</button>
      <${Button} type="submit" variant="primary" icon=${busy ? undefined : 'plug'} disabled=${!user.trim() || busy}>${busy ? 'Conectando…' : 'Conectar'}<//>
    </div>
  </form>`
}

/** Cabeçalho do painel: com quem está conectado, de que tipo, e o que está rodando. */
export function ConnectionBar() {
  const { session, busy, engineOk } = state
  if (!engineOk) {
    return html`<div class="conn">
      <span class="conn-dot" style="background:var(--danger)"></span>
      <span class="conn-name">Motor tds-orca indisponível</span>
    </div>`
  }
  if (!session) {
    return html`<div class="conn">
      <span class="conn-dot"></span>
      <div class="grow">
        <div class="conn-name">Desconectado</div>
        <div class="muted xs">Escolha um ambiente para compilar e administrar.</div>
      </div>
      ${state.tab !== 'servers' && html`<${Button} size="sm" icon="plug" onClick=${() => set({ tab: 'servers' })}>Conectar<//>`}
    </div>`
  }
  return html`<div class="conn">
    <span class="conn-dot on"></span>
    <div class="grow">
      <div class="row">
        <span class="conn-name trunc" title=${`${session.serverName} (${session.address}:${session.port})`}>${session.serverName}</span>
        <${Icon} name="chevron-right" size=${12} class="muted" />
        <span class="conn-name trunc">${session.environment}</span>
        <${TierBadge} tier=${session.tier} />
        ${session.monitorOnly && html`<${MonitorBadge} />`}
      </div>
      <div class="muted xs trunc">
        ${session.user || 'sem usuário'} · build ${session.build || '?'}${busy ? html` · <span class="info">${busyLabel(busy)}…</span>` : ''}
      </div>
    </div>
    ${busy && html`<span class="info" title=${busy}><${Icon} name="loader" size=${15} class="spin" /></span>`}
    <${Button} size="sm" variant="ghost" icon="unlink" title="Desconectar" onClick=${disconnect}>Sair<//>
  </div>`
}

const BUSY = {
  compile: 'compilando',
  'patch.apply': 'aplicando pacote',
  'patch.validate': 'validando pacote',
  'rpo.defrag': 'desfragmentando o RPO',
  'rpo.revalidate': 'revalidando o RPO',
  'rpo.checkIntegrity': 'verificando o RPO',
  'rpo.delete': 'apagando do RPO',
  'session.connect': 'conectando',
  'patch.generate': 'gerando pacote'
}
const busyLabel = (op) => BUSY[op] ?? op
