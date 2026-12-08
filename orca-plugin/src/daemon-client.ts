// Cliente mínimo do daemon tds-orca, só com módulos do Node: o plugin não leva node_modules.
// Espelha engine/src/client.ts e engine/src/paths.ts (protocolo NDJSON versão 1).
import { createConnection, type Socket } from 'node:net'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type Caller = { kind: 'human' | 'agent' | 'cli'; name?: string; cwd?: string }
export type DaemonEvent = { type: string; [k: string]: any }

export class DaemonError extends Error {
  data?: Record<string, unknown>
  constructor(public code: string, message: string) {
    super(message)
  }
}

export function socketPath(): string {
  const home = process.env.TDSO_HOME || join(homedir(), '.tds-orca')
  if (process.platform === 'win32') {
    const user = (process.env.USERNAME || 'user').replace(/[^A-Za-z0-9_-]/g, '_')
    return `\\\\.\\pipe\\tds-orca-${user}`
  }
  const preferred = join(home, 'daemon.sock')
  if (Buffer.byteLength(preferred) <= 100) return preferred
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0
  const dir = join('/tmp', `tds-orca-${uid}`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return join(dir, `${createHash('sha256').update(home).digest('hex').slice(0, 12)}.sock`)
}

export class DaemonClient {
  private sock?: Socket
  private nextId = 1
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  onEvent: (e: DaemonEvent) => void = () => {}
  onClose: () => void = () => {}

  get connected(): boolean {
    return !!this.sock && !this.sock.destroyed
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = createConnection(socketPath())
      s.setEncoding('utf8')
      s.once('connect', () => {
        this.sock = s
        resolve()
      })
      s.once('error', reject)
      let buf = ''
      s.on('data', (chunk: string) => {
        buf += chunk
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 1)
          if (!line.trim()) continue
          const msg = JSON.parse(line)
          if (msg.event) {
            this.onEvent(msg.event)
            continue
          }
          const p = this.pending.get(msg.id)
          if (!p) continue
          this.pending.delete(msg.id)
          if (msg.error) p.reject(Object.assign(new DaemonError(msg.error.code, msg.error.message), { data: msg.error.data }))
          else p.resolve(msg.result)
        }
      })
      s.on('close', () => {
        for (const p of this.pending.values()) p.reject(new DaemonError('unavailable', 'Conexão com o daemon encerrada'))
        this.pending.clear()
        this.sock = undefined
        this.onClose()
      })
    })
  }

  request<T = any>(method: string, params?: unknown): Promise<T> {
    if (!this.sock) return Promise.reject(new DaemonError('unavailable', 'Sem conexão com o daemon tds-orca'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.sock!.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }

  close(): void {
    this.sock?.end()
  }
}

/** Abre a conexão; se não houver daemon, sobe `<enginePath> daemon` e tenta por até 15 s. */
export async function connectDaemon(enginePath: string, caller: Caller): Promise<DaemonClient> {
  const c = new DaemonClient()
  try {
    await c.open()
  } catch {
    await startDaemon(enginePath)
    const end = Date.now() + 15_000
    for (;;) {
      try {
        await c.open()
        break
      } catch (e) {
        if (Date.now() > end) {
          throw new DaemonError('unavailable', `O daemon tds-orca não subiu. Instale com "npm i -g tds-orca" ou ajuste "Executável tdso" nas configurações do plugin.`)
        }
        await new Promise((r) => setTimeout(r, 250))
      }
    }
  }
  await c.request('hello', { caller })
  await c.request('subscribe')
  return c
}

function startDaemon(enginePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(enginePath, ['daemon'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: process.platform === 'win32'
    })
    child.once('error', (e) => reject(new DaemonError('unavailable', `Não consegui executar "${enginePath}": ${e.message}`)))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
