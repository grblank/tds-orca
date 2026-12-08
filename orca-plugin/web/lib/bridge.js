// Conversa com o worker do plugin (src/worker.ts). Os nomes seguem src/protocol.ts.
const orca = () => window.orca

/** Erro de uma operação do daemon, com o código (needs_password, denied, not_connected...) e os dados. */
export class TdsError extends Error {
  constructor(code, message, data) {
    super(message)
    this.code = code
    this.data = data
  }
}

// O ORCA recusa o que não é JSON (undefined, funções): limpa antes de mandar.
const json = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))

export function request(name, input, timeoutMs = 30_000) {
  return orca().plugin.request(name, json(input), { timeoutMs })
}

export function on(event, handler) {
  return orca().plugin.on(event, handler)
}

/** Operação do daemon como pessoa. Devolve o resultado ou lança TdsError. */
export async function tds(method, params = {}) {
  let r
  try {
    r = await request('tds.call', { method, params: json(params) }, 120_000)
  } catch (e) {
    throw new TdsError(e?.code === 'timeout' ? 'timeout' : 'failed', e?.code === 'timeout' ? 'O servidor demorou mais de 2 minutos para responder.' : String(e?.message ?? e))
  }
  if (!r.ok) throw new TdsError(r.code, r.message, r.data)
  return r.result
}

let seq = 0
const uid = (p) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`

// Operações longas (aplicar pacote, desfragmentar): o worker responde já e entrega por tds.result.
const jobs = new Map()
let jobsWired = false
function wireJobs() {
  if (jobsWired) return
  jobsWired = true
  on('tds.result', ({ jobId, reply }) => {
    const j = jobs.get(jobId)
    if (!j) return
    jobs.delete(jobId)
    reply.ok ? j.resolve(reply.result) : j.reject(new TdsError(reply.code, reply.message, reply.data))
  })
}

/** Como tds(), sem o limite de 2 minutos. */
export async function tdsLong(method, params = {}) {
  wireJobs()
  const jobId = uid('job')
  const done = new Promise((resolve, reject) => jobs.set(jobId, { resolve, reject }))
  await request('tds.start', { jobId, method, params: json(params) })
  return done
}

// Diálogo nativo do sistema (zenity, kdialog, Finder, Explorer), aberto pelo worker.
const picks = new Map()
let picksWired = false
function wirePicks() {
  if (picksWired) return
  picksWired = true
  on('tds.picked', (r) => {
    const p = picks.get(r.id)
    if (!p) return
    picks.delete(r.id)
    p(r)
  })
}

/**
 * Abre o diálogo de arquivos do sistema. Devolve os caminhos, [] se a pessoa cancelou, ou
 * {unavailable, message} quando não há diálogo (a tela pede para colar o caminho).
 */
export async function pick({ kind, multiple = false, title, purpose }) {
  wirePicks()
  const id = uid('pick')
  const done = new Promise((resolve) => picks.set(id, resolve))
  await request('tds.pick', { id, kind, multiple, title, purpose })
  const r = await done
  if (r.paths) return { paths: r.paths }
  if (r.cancelled) return { paths: [] }
  if (r.unavailable) return { paths: [], unavailable: true, message: r.message }
  return { paths: [], error: r.message ?? 'O diálogo de arquivos falhou.' }
}

export const compile = (files, syntaxOnly = false) => request('tds.compile', { files, syntaxOnly })
export const openFile = (file) => request('tds.open', { file })
export const changed = () => request('tds.changed')
export const fsList = (mode, path) => request('tds.fs.list', path ? { mode, path } : { mode })
export const fsSearch = (query, limit = 200) => request('tds.fs.search', { query, limit })
export const fsStat = (paths) => request('tds.fs.stat', { paths })
export const bootstrap = () => request('tds.bootstrap', undefined, 60_000)
