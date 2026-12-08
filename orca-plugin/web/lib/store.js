// Estado do painel num lugar só. As telas leem com useStore() e mudam com set().
import { useEffect, useState } from '../vendor/preact-htm.js'

export const state = {
  ready: false,
  engineOk: true,
  engineError: '',
  /** Sessão aberta no daemon (sem token): serverName, environment, tier, agentAccess, user, via... */
  session: null,
  /** Operação exclusiva em andamento no daemon (compile, patch.apply...). */
  busy: null,
  inventory: { servers: [], warnings: [], projectRoot: null, projectFile: null },
  activity: [],
  current: null,
  compileOnSave: false,
  cwd: null,
  /** Última compilação: { files, label, result?, error?, at }. */
  compiled: null,
  compiling: false,
  tab: 'servers',
  /** Ambiente escolhido na árvore de servidores: { server, environment? }. */
  selected: null
}

const listeners = new Set()

export function set(patch) {
  Object.assign(state, typeof patch === 'function' ? patch(state) : patch)
  for (const l of listeners) l()
}

export function useStore() {
  const [, bump] = useState(0)
  useEffect(() => {
    const l = () => bump((n) => n + 1)
    listeners.add(l)
    return () => listeners.delete(l)
  }, [])
  return state
}

export const TIER = {
  production: { label: 'Produção', tone: 'danger' },
  homolog: { label: 'Homologação', tone: 'warn' },
  development: { label: 'Desenvolvimento', tone: 'ok' }
}
export const tierOf = (t) => TIER[t] ?? { label: 'Sem tipo', tone: '' }

export const ACCESS = {
  none: { label: 'Nada', hint: 'Agentes não usam este ambiente.' },
  read: { label: 'Ler', hint: 'Status, inspetor, monitor e informações do RPO.' },
  compile: { label: 'Compilar', hint: 'Ler e compilar fontes.' },
  admin: { label: 'Administrar', hint: 'Também aplicar pacotes, apagar do RPO, desfragmentar e derrubar usuários.' }
}

export const SERVER_TYPE = {
  totvs_server_protheus: 'Protheus',
  totvs_server_logix: 'Logix',
  totvs_server_totvstec: 'TOTVS Tec'
}

export const findServer = (id) => state.inventory.servers.find((s) => s.id === id)
export const basename = (p) => String(p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? p
export const dirname = (p) => {
  const s = String(p ?? '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return i > 0 ? s.slice(0, i) : s
}
/** Caminho curto para mostrar: relativo ao workspace ou com ~. */
export function shortPath(p) {
  const s = String(p ?? '')
  if (state.cwd && s.startsWith(state.cwd)) return s.slice(state.cwd.length).replace(/^[\\/]/, '') || basename(s)
  return s.replace(/^\/home\/[^/]+/, '~').replace(/^\/Users\/[^/]+/, '~')
}
export const fmtSize = (n) =>
  n == null ? '' : n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`
export const fmtDate = (ms) =>
  ms ? new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''
export const fmtTime = (ms) => (ms ? new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '')
export function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 45) return 'agora'
  if (s < 3600) return `há ${Math.round(s / 60)} min`
  if (s < 86400) return `há ${Math.round(s / 3600)} h`
  return fmtDate(ms)
}
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
