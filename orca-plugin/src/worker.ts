// Worker do plugin TDS. Fala com o daemon tds-orca (que mantém o advpls e a sessão com o AppServer)
// e liga isso ao ORCA: painel, barra de status, F9, compilar ao salvar, seletor de arquivos e guarda de agentes.
import type { OrcaWorkerApi } from 'orca/worker'
import './protocol'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { connectDaemon, DaemonError, type DaemonClient, type DaemonEvent } from './daemon-client'
import { pick, type PickFilter } from './dialogs'
import { ADVPL_SOURCE, agentWrites, CP1252_FILE, defaultDir, expandHome, findByText, fingerprint, fingerprintFile, gitChanged, keyId, list, looksCp1252, orcaKeys, places, search, statAll, textKey, userDir, type ListMode } from './files'

/** Comandos de terminal que alteram o RPO. O daemon também barra; o hook só avisa o agente antes. */
const DESTRUCTIVE_CLI = /\btdso\b[^\n]*?\b(patch\s+apply|rpo\s+(defrag|delete|revalidate))\b/i
const IDENTITY_SPOOF = /\bTDSO_(CALLER|AGENT_NAME|HOME)\s*=/
/** ~/.tds-orca e ~/.totvsls guardam logins salvos (tokens de reconexão): agentes não leem nem escrevem lá. */
const LOGIN_STORE = /(^|[\\/"'\s~=])\.(tds-orca|totvsls)([\\/"'\s]|$)/

type PickPurpose = 'patches' | 'includes' | 'ini' | 'output'

const OPEN_IN_TDS = 'Abra o arquivo no editor “TDS (cp1252)” (seletor de visualização no topo do editor, ao lado de Source) e salve por lá.'
/** Pedaço de arquivo por mensagem entre o editor e o worker (o canal aceita ~65 KB; em base64 isto dá ~54 KB). */
const EDITOR_CHUNK = 40 * 1024

/** Um editor TDS (cp1252) aberto. O ORCA não informa o caminho: o worker acha o arquivo pela chave do texto. */
type EditorEntry = {
  path: string | null
  /** Vários arquivos com o mesmo conteúdo: a pessoa escolhe qual abriu. */
  matches: string[]
  download?: { bytes: Buffer; fp: string }
  upload?: { size: number; parts: Buffer[]; got: number }
}

/**
 * Por que o editor de texto do ORCA não deve gravar este fonte (ou null). Ele decodifica tudo como UTF-8:
 * num arquivo cp1252, cada acento vira U+FFFD e gravar perde o byte original para sempre.
 */
export function encodingProblem(text: string): string | null {
  if (text.includes('\uFFFD')) {
    return `Este fonte está em cp1252 e o editor de texto do ORCA o leu como UTF-8: gravar daqui trocaria os acentos por �. ${OPEN_IN_TDS}`
  }
  // Acento digitado aqui iria para o disco em UTF-8, e o AppServer lê cp1252. BOM = UTF-8 de propósito.
  if (!text.startsWith('\uFEFF') && /[^\x00-\x7f]/.test(text)) {
    return `O editor de texto do ORCA grava em UTF-8 e o AppServer espera cp1252: os acentos sairiam errados no Protheus. ${OPEN_IN_TDS}`
  }
  return null
}

const TIER_LABEL: Record<string, string> = { production: 'produção', homolog: 'homologação', development: 'desenvolvimento' }

type Session = { serverName: string; environment: string; user: string; agentAccess: string; tier?: string | null; monitorOnly?: boolean } | null
type CompileResult = { ok: boolean; errors: number; warnings: number; files: unknown[]; diagnostics: { file: string; line: number; severity: string; message: string }[] }

export default function activate(orca: OrcaWorkerApi): void {
  let client: DaemonClient | undefined
  let connecting: Promise<DaemonClient> | undefined
  let session: Session = null
  let busy: string | null = null
  /** O "fonte atual": o último AdvPL/TLPP salvo. É o que o F9 compila (o ORCA não informa o editor ativo). */
  let current: string | null = null
  let lastCompile: { text: string; tone: 'success' | 'danger'; until: number } | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let statusTimer: ReturnType<typeof setTimeout> | undefined
  /** Pasta do workspace em foco: é onde o daemon procura o tds-orca.yaml do projeto. */
  let cwd: string | null = null
  const cfg = { enginePath: 'tdso', compileOnSave: false, markAgents: true, guardEncoding: true }
  /** Editores TDS (cp1252) abertos: id do frame → arquivo achado no disco (o ORCA não informa o caminho). */
  const editors = new Map<string, EditorEntry>()
  /** Chave do texto → arquivo: do disco (cache da busca) e dos espelhos de alterações não salvas. */
  const knownKeys = new Map<string, string>()
  const mirrorKeys = new Map<string, string>()
  /** Gravações do editor TDS: o hook do ORCA, que vem logo depois, não deve tratar como gravação do Source. */
  const editorWrites = new Map<string, { at: number; error?: string }>()
  const caller = () => ({ kind: 'human' as const, name: 'orca', ...(cwd ? { cwd } : {}) })

  // Hooks têm 2 s para decidir: as configurações ficam em memória.
  const loadSettings = async () => {
    const s = await orca.settings.get()
    cfg.enginePath = typeof s.enginePath === 'string' && s.enginePath ? s.enginePath : 'tdso'
    cfg.compileOnSave = s.compileOnSave === true
    cfg.markAgents = s.markAgents !== false
    cfg.guardEncoding = s.guardEncoding !== false
  }
  const settingsLoaded = loadSettings().catch(() => undefined)
  orca.settings.onDidChange(() => void loadSettings())
  void orca.storage.get('lastSaved').then((v) => {
    current = typeof v === 'string' ? v : null
    statusBar()
  })

  // ---------------------------------------------------------------- barra de status

  const statusBar = () => {
    const showCompile = lastCompile && (lastCompile.tone === 'danger' || Date.now() < lastCompile.until)
    const text = busy
      ? `TDS: ${busy === 'compile' ? 'compilando' : busy.replace(/^.*\./, '')}…`
      : showCompile
        ? `TDS: ${lastCompile!.text}`
        : session
          ? `TDS: ${session.serverName}/${session.environment}`
          : client
            ? 'TDS: desconectado'
            : 'TDS: motor parado'
    const tone = busy ? 'accent' : showCompile ? lastCompile!.tone : session ? (session.agentAccess === 'admin' ? 'warning' : 'success') : 'neutral'
    const lines = session
      ? [
          `${session.serverName} · ${session.environment} · ${session.user}`,
          `${session.tier ? TIER_LABEL[session.tier] : 'sem tipo (tratado como produção)'} · agentes: ${session.agentAccess}`
        ]
      : ['Abra o painel TDS Protheus para conectar']
    lines.push(current ? `Ctrl+F9 compila: ${basename(current)}` : 'Ctrl+F9 compila o último fonte salvo (salve um com Ctrl+S)')
    void orca.host.call('statusBar.update', { id: 'tds-session', text, tone, tooltip: lines.join('\n') }).catch(() => undefined)
  }

  // ---------------------------------------------------------------- daemon

  const onEvent = (e: DaemonEvent) => {
    if (e.type === 'session') session = e.session ?? null
    if (e.type === 'busy') busy = e.op ?? null
    if (e.type === 'session' || e.type === 'busy') statusBar()
    if (e.type === 'session') toEditors(null, 'tds.editor.session', { connected: !!session, monitorOnly: !!session?.monitorOnly })
    if (e.type === 'activity' && e.activity?.caller?.kind === 'agent' && !e.activity.ok && /denied|exige|não por um agente/.test(e.activity.summary)) {
      void orca.host.call('notifications.show', {
        title: `TDS: agente ${e.activity.caller.name ?? ''} foi barrado`,
        body: `${e.activity.op}: ${e.activity.summary}`.slice(0, 300)
      })
    }
    if (e.type !== 'log') orca.panels.post('tds.event', e as any)
  }

  const daemon = (): Promise<DaemonClient> => {
    if (client?.connected) return Promise.resolve(client)
    connecting ??= (async () => {
      const c = await connectDaemon(cfg.enginePath, caller())
      c.onEvent = onEvent
      c.onClose = () => {
        client = undefined
        session = null
        busy = null
        statusBar()
        orca.panels.post('tds.engine', { ok: false, error: 'O daemon tds-orca parou; reconectando.' })
        clearTimeout(reconnectTimer)
        reconnectTimer = setTimeout(() => void daemon().catch(() => undefined), 5_000)
      }
      client = c
      const st = await c.request('status')
      session = st.session ?? null
      statusBar()
      orca.panels.post('tds.engine', { ok: true })
      return c
    })().finally(() => (connecting = undefined))
    return connecting
  }

  // Com item na barra de status o worker fica vivo enquanto o plugin estiver ligado.
  void settingsLoaded.then(() => daemon()).catch((e) => {
    orca.log(`tds-orca indisponível: ${(e as Error).message}`)
    statusBar()
  })

  const call = async <T = any>(method: string, params?: unknown): Promise<T> => (await daemon()).request<T>(method, params)

  /** Envelope para o painel: o código (needs_password, denied...) e os dados do erro chegam inteiros. */
  const reply = async (method: string, params?: unknown) => {
    try {
      return { ok: true as const, result: ((await call(method, params ?? {})) ?? null) as any }
    } catch (e) {
      const code = e instanceof DaemonError ? e.code : 'failed'
      const data = e instanceof DaemonError ? (e.data as any) : undefined
      return { ok: false as const, code, message: (e as Error).message, ...(data ? { data } : {}) }
    }
  }

  // ---------------------------------------------------------------- workspace em foco

  const workspaces = async (): Promise<{ id: string; name: string; path: string }[]> =>
    (await orca.host.call('workspace.list').catch(() => ({ workspaces: [] as { id: string; name: string; path: string }[] }))).workspaces

  const setWorkspace = async (workspaceId: string | undefined) => {
    const path = workspaceId ? ((await workspaces()).find((w) => w.id === workspaceId)?.path ?? null) : null
    if (path === cwd) return
    cwd = path
    if (client?.connected) await client.request('hello', { caller: caller() }).catch(() => undefined)
    orca.panels.post('tds.event', { type: 'inventory', cwd })
  }
  orca.events.on('workspace.changed', ({ context }) => setWorkspace(context?.workspaceId ?? undefined))

  // ---------------------------------------------------------------- editores TDS (cp1252)

  const samePath = (a: string, b: string) => (process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b)

  /** Avisa os editores abertos nestes arquivos (null: todos). Um editor fechado só não recebe. */
  const toEditors = (files: string[] | null, event: string, payload: Record<string, any>) => {
    for (const [id, e] of editors) {
      if (files && !(e.path && files.some((f) => samePath(resolve(f), e.path!)))) continue
      try {
        orca.panels.post(event as any, payload as any, { panel: id })
      } catch {
        editors.delete(id)
      }
    }
  }

  const roots = async () => {
    const all = (await workspaces()).map((w) => w.path)
    return [...new Set([...(cwd ? [cwd] : []), ...all])]
  }

  // ---------------------------------------------------------------- compilação

  const setCurrent = (file: string | null) => {
    current = file
    void orca.storage.set('lastSaved', file)
    orca.panels.post('tds.current', { file })
    statusBar()
  }

  /** Compilações em andamento: o Ctrl+F9 dentro do editor TDS chega duas vezes (atalho do editor e do ORCA). */
  const inflight = new Map<string, { at: number; done: Promise<Awaited<ReturnType<typeof reply>>> }>()

  /** Única porta de compilação: F9, Ctrl+F10, salvar e painel. Atualiza status, painel e notifica erros. */
  const compile = (files: string[], syntaxOnly = false, label = files.length === 1 ? basename(files[0]) : `${files.length} itens`) => {
    const key = `${syntaxOnly}\n${files.join('\n')}`
    const running = inflight.get(key)
    if (running && Date.now() - running.at < 2_000) return running.done
    const done = runCompile(files, syntaxOnly, label).finally(() => inflight.get(key)?.done === done && inflight.delete(key))
    inflight.set(key, { at: Date.now(), done })
    return done
  }

  const runCompile = async (files: string[], syntaxOnly: boolean, label: string) => {
    toEditors(files, 'tds.editor.compiling', {})
    const r = await reply('compile', { files, syntaxOnly })
    if (r.ok) {
      const c = r.result as CompileResult
      lastCompile = c.ok
        ? { text: `✓ ${label}${c.warnings ? ` (${c.warnings} aviso${c.warnings > 1 ? 's' : ''})` : ''}`, tone: 'success', until: Date.now() + 8_000 }
        : { text: `✗ ${c.errors} erro${c.errors > 1 ? 's' : ''} · ${label}`, tone: 'danger', until: 0 }
      if (!c.ok) {
        const first = c.diagnostics?.find((d) => d.severity === 'error')
        void orca.host.call('notifications.show', {
          title: `TDS: ${c.errors} erro(s) em ${label}`,
          body: first ? `${basename(first.file)}:${first.line}: ${first.message}` : 'Veja a aba Compilar do painel TDS.'
        })
      }
      orca.panels.post('tds.compiled', { files, label, result: c as any, at: Date.now() })
      toEditors(files, 'tds.editor.compiled', { result: c as any })
    } else {
      lastCompile = { text: `✗ ${r.code === 'not_connected' ? 'sem conexão' : 'falhou'} · ${label}`, tone: 'danger', until: 0 }
      orca.panels.post('tds.compiled', { files, label, error: r.message, at: Date.now() })
      toEditors(files, 'tds.editor.compiled', { error: r.message })
    }
    statusBar()
    clearTimeout(statusTimer)
    statusTimer = setTimeout(statusBar, 8_500)
    return r
  }

  const describe = (r: Awaited<ReturnType<typeof reply>>, label: string): string => {
    if (!r.ok) return `TDS: ${r.message}`
    const c = r.result as CompileResult
    if (c.ok) return `TDS: ${label} compilado${c.warnings ? ` (${c.warnings} aviso(s))` : ''}.`
    const first = c.diagnostics?.find((d) => d.severity === 'error')
    return `TDS: ${c.errors} erro(s) em ${label}${first ? ` (linha ${first.line}: ${first.message})` : ''}`
  }

  const resolvePath = async (workspaceId: string | null, path: string): Promise<string | null> => {
    if (isAbsolute(path)) return path
    if (!workspaceId) return null
    const ws = (await workspaces()).find((w) => w.id === workspaceId)
    return ws ? join(ws.path, path) : null
  }

  /** O que "salvar" faz no TDS: vira o fonte atual e, com "compilar ao salvar", compila. Devolve se compilou. */
  const saved = async (file: string, waitDisk?: () => Promise<void>): Promise<boolean> => {
    if (ADVPL_SOURCE.test(file)) setCurrent(file)
    if (!cfg.compileOnSave || !session || !ADVPL_SOURCE.test(file)) return false
    const note = (text: string) => {
      lastCompile = { text, tone: 'success', until: Date.now() + 6_000 }
      statusBar()
      clearTimeout(statusTimer)
      statusTimer = setTimeout(statusBar, 6_500)
      return false
    }
    if (session.monitorOnly) return note(`salvo; ${session.serverName} é só para monitorar`)
    // Salvar nunca compila em produção (nem em ambiente sem tipo): lá é F9, de propósito.
    if (session.tier !== 'homolog' && session.tier !== 'development') {
      return note(`salvo; ${session.tier ? 'produção' : 'ambiente sem tipo'} só compila com Ctrl+F9`)
    }
    await waitDisk?.()
    void compile([file])
    return true
  }

  /** O hook roda antes da gravação: espera o arquivo mudar no disco (até 3 s) e então segue como salvo. */
  const afterSave = async (workspaceId: string | null, path: string) => {
    const file = await resolvePath(workspaceId, path)
    if (!file) return
    const mtime = () => {
      try {
        return statSync(file).mtimeMs
      } catch {
        return 0
      }
    }
    const before = mtime()
    await saved(file, async () => {
      const end = Date.now() + 3_000
      while (mtime() === before && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
    })
  }

  // ---------------------------------------------------------------- hooks

  const editorOn = (file: string) => [...editors.values()].some((e) => e.path !== null && samePath(e.path, file))
  const sameAsDisk = async (file: string, text: string) => {
    const bytes = await readFile(file).catch(() => null)
    return !!bytes && orcaKeys(bytes).includes(keyId(textKey(text)))
  }

  orca.hooks.on('editor.save.before', async (event) => {
    // O ORCA lê e grava UTF-8. Fonte TOTVS é cp1252: quem grava é o editor TDS; aqui só se barra o que estragaria
    // o arquivo (salvar pela visão Source) e o que o ORCA tenta regravar depois que o editor TDS já gravou.
    if (!CP1252_FILE.test(event.path)) return
    await settingsLoaded
    const full = await resolvePath(event.workspaceId, event.path)
    if (full && editorOn(full)) {
      const w = editorWrites.get(full)
      if (w && Date.now() - w.at < 5_000) {
        editorWrites.delete(full)
        return { deny: w.error ?? 'o editor TDS (cp1252) já gravou este arquivo, em cp1252.' }
      }
      // Ctrl+S sem alterações: o ORCA regravaria o texto como leu, com � no lugar de cada acento.
      if (event.text.includes('\uFFFD') && (await sameAsDisk(full, event.text))) {
        return { deny: 'não há alterações para gravar (o editor TDS grava este arquivo em cp1252 quando há).' }
      }
    }
    if (cfg.guardEncoding) {
      const problem = encodingProblem(event.text)
      if (problem) return { deny: problem }
    }
    if (ADVPL_SOURCE.test(event.path)) void afterSave(event.workspaceId, event.path).catch(() => undefined)
  })

  orca.hooks.on('agent.launch.before', (event, next) => {
    if (!cfg.markAgents) return
    return next({ ...event, env: { ...event.env, TDSO_CALLER: 'agent', TDSO_AGENT_NAME: event.agent } })
  })

  orca.hooks.on('agent.tool.before', async (event) => {
    const cp = await cp1252Guard(event.tool, event.input, event.workspaceId)
    if (cp) return { deny: cp }
    const input = event.input as { command?: unknown } | null
    let raw = ''
    try {
      raw = JSON.stringify(event.input ?? '')
    } catch {
      /* entrada sem JSON: segue só com o comando */
    }
    if (LOGIN_STORE.test(raw)) {
      return {
        deny:
          'Os logins salvos do TDS (~/.totvsls) e do tds-orca (~/.tds-orca) ficam fora do alcance de agentes. ' +
          'Para servidores e ambientes use tds_servers / tds_doctor (MCP) ou `tdso servers`.'
      }
    }
    const command = typeof input?.command === 'string' ? input.command : ''
    if (!command) return
    if (IDENTITY_SPOOF.test(command)) {
      return { deny: 'O plugin TDS não deixa agentes mudarem TDSO_CALLER/TDSO_AGENT_NAME/TDSO_HOME. Peça a uma pessoa para rodar este comando.' }
    }
    if (DESTRUCTIVE_CLI.test(command) && session && session.agentAccess !== 'admin') {
      return {
        deny:
          `Em ${session.serverName}/${session.environment} agentes têm acesso "${session.agentAccess}"; aplicar pacote, ` +
          'desfragmentar, revalidar ou apagar do RPO exige "admin". Explique o que quer fazer e peça a uma pessoa.'
      }
    }
  })

  /**
   * As ferramentas de arquivo dos agentes gravam UTF-8: num fonte cp1252, cada acento vira � e se perde.
   * Barra a edição e aponta as ferramentas do MCP tds que leem e gravam cp1252.
   */
  const cp1252Guard = async (tool: string, input: unknown, workspaceId: string | null): Promise<string | null> => {
    const w = agentWrites(tool, input)
    if (!w) return null
    await settingsLoaded
    if (!cfg.guardEncoding) return null
    const use = 'Use as ferramentas do MCP tds, que leem e gravam cp1252: tds_source_read, tds_source_edit e tds_source_write.'
    const name = basename(w.files[0])
    for (const f of w.files) {
      const full = isAbsolute(f) ? f : await resolvePath(workspaceId, f)
      let bytes: Uint8Array | null = null
      try {
        if (full) bytes = readFileSync(full)
      } catch {
        bytes = null // arquivo novo
      }
      if (bytes && looksCp1252(bytes)) {
        return `${basename(f)} é cp1252 (a codificação dos fontes TOTVS) e ${tool} grava em UTF-8: os acentos do arquivo virariam �. ${use}`
      }
    }
    if (w.text.some((t) => /[^\x00-\x7f]/.test(t))) {
      return `O texto tem acentos ou caracteres especiais e ${tool} gravaria ${name} em UTF-8; fontes TOTVS são cp1252. ${use}`
    }
    return null
  }

  // ---------------------------------------------------------------- comandos

  orca.commands.register('tds.status', async () => {
    try {
      const st = await call('status')
      const f = current ? ` Ctrl+F9 compila ${basename(current)}.` : ''
      if (!st.session) return `TDS: nenhum servidor conectado. Abra o painel TDS Protheus para conectar.${f}`
      const s = st.session
      const tier = s.tier ? TIER_LABEL[s.tier] : 'sem tipo (tratado como produção)'
      return `TDS: ${s.serverName} (${s.address}:${s.port}), ambiente ${s.environment} (${tier}), usuário ${s.user}. Agentes: ${s.agentAccess}.${f}`
    } catch (e) {
      return `TDS: ${(e as Error).message}`
    }
  })

  orca.commands.register('tds.compileCurrent', async () => {
    if (!current) {
      return 'TDS: o ORCA não informa qual arquivo está aberto. Salve o fonte (Ctrl+S) e aperte Ctrl+F9 de novo: o TDS compila o último fonte salvo.'
    }
    return describe(await compile([current]), basename(current))
  })

  orca.commands.register('tds.compileChanged', async () => {
    if (!cwd) return 'TDS: abra um workspace para compilar os fontes alterados.'
    const files = await gitChanged(cwd)
    if (!files.length) return 'TDS: nenhum fonte AdvPL/TLPP alterado no git deste workspace.'
    return describe(await compile(files, false, `${files.length} alterado(s)`), `${files.length} fonte(s) alterado(s)`)
  })

  orca.commands.register('tds.toggleCompileOnSave', async () => {
    await orca.settings.set('compileOnSave', !cfg.compileOnSave)
    cfg.compileOnSave = !cfg.compileOnSave
    return `TDS: compilar ao salvar ${cfg.compileOnSave ? 'ligado (nunca em produção)' : 'desligado'}.`
  })

  orca.commands.register('tds.disconnect', async () => {
    try {
      await call('session.disconnect')
      return 'TDS: desconectado.'
    } catch (e) {
      return `TDS: ${(e as Error).message}`
    }
  })

  // ---------------------------------------------------------------- painel

  orca.panels.handle('tds.bootstrap', async () => {
    try {
      if (!cwd) await setWorkspace((await orca.host.call('workspace.readContext').catch(() => null))?.workspaceId)
      const [status, inventory, activity] = await Promise.all([call('status'), call('inventory'), call('activity', { limit: 100 })])
      return { engineOk: true, status, inventory, activity, current, compileOnSave: cfg.compileOnSave, cwd }
    } catch (e) {
      return { engineOk: false, engineError: (e as Error).message, status: null, inventory: null, activity: [], current, compileOnSave: cfg.compileOnSave, cwd }
    }
  })

  orca.panels.handle('tds.call', async ({ method, params }) => reply(method, params))

  orca.panels.handle('tds.start', async ({ jobId, method, params }, { panel }) => {
    void reply(method, params).then((r) => orca.panels.post('tds.result', { jobId, reply: r }, { panel: panel.id }))
    return { started: true as const }
  })

  // Pastas grandes passam dos 2 min de uma requisição do painel: responde já e entrega por tds.compiled.
  orca.panels.handle('tds.compile', async ({ files, syntaxOnly }) => {
    if (files.length === 1 && files[0] !== current && ADVPL_SOURCE.test(files[0])) setCurrent(files[0])
    void compile(files, !!syntaxOnly)
    return { started: true as const }
  })

  orca.panels.handle('tds.changed', async () => ({ files: cwd ? await gitChanged(cwd) : [], cwd }))

  orca.panels.handle('tds.open', async ({ file }) => {
    const ws = (await workspaces())
      .filter((w) => file === w.path || file.startsWith(w.path.endsWith(sep) ? w.path : w.path + sep))
      .sort((a, b) => b.path.length - a.path.length)[0]
    if (!ws) return { ok: false, message: `${basename(file)} não está em nenhum workspace aberto no ORCA.` }
    try {
      await orca.host.call('editor.open', { workspaceId: ws.id, path: relative(ws.path, file) })
      return { ok: true }
    } catch (e) {
      return { ok: false, message: (e as Error).message }
    }
  })

  // Editor TDS (cp1252): o frame manda a chave do texto que o ORCA lhe deu; o worker acha o arquivo, lê e grava
  // os bytes (o ORCA só grava UTF-8). Só o arquivo achado para aquele frame é lido ou gravado.
  const editorInfo = (path: string | null) => ({
    path,
    name: path ? basename(path) : null,
    rel: path ? displayPath(path) : null,
    connected: !!session,
    monitorOnly: !!session?.monitorOnly
  })
  let wsCache: { at: number; list: { name: string; path: string }[] } = { at: 0, list: [] }
  const displayPath = (file: string) => {
    if (Date.now() - wsCache.at > 10_000) void workspaces().then((list) => (wsCache = { at: Date.now(), list })).catch(() => undefined)
    const ws = wsCache.list.filter((w) => file.startsWith(w.path + sep)).sort((a, b) => b.path.length - a.path.length)[0]
    return ws ? `${ws.name}/${relative(ws.path, file).split(sep).join('/')}` : file
  }
  const remember = (map: Map<string, string>, key: string, path: string) => {
    map.delete(key)
    map.set(key, path)
    if (map.size > 300) map.delete(map.keys().next().value!)
  }
  const entry = (panel: string): EditorEntry => {
    let e = editors.get(panel)
    if (!e) editors.set(panel, (e = { path: null, matches: [] }))
    return e
  }

  orca.panels.handle('tds.editor.open', async ({ key }, { panel }) => {
    const e: EditorEntry = { path: null, matches: [] }
    editors.set(panel.id, e)
    wsCache = { at: Date.now(), list: await workspaces().catch(() => []) }
    const id = keyId(key)
    let found: string[] = []
    let mirror = false
    const m = mirrorKeys.get(id)
    const k = knownKeys.get(id)
    if (m && existsSync(m)) {
      found = [m]
      mirror = true
    } else if (k && orcaKeys(await readFile(k).catch(() => Buffer.alloc(0))).includes(id)) found = [k]
    else found = await findByText(await roots(), key).catch(() => [])
    if (found.length === 1) {
      e.path = found[0]
      if (!mirror) remember(knownKeys, id, e.path)
    } else e.matches = found
    return { ...editorInfo(e.path), mirror, matches: found.map((p) => ({ path: p, name: basename(p), rel: displayPath(p) })) }
  })

  orca.panels.handle('tds.editor.use', async ({ path }, { panel }) => {
    const e = entry(panel.id)
    if (!e.matches.includes(path)) return { ...editorInfo(null), message: 'Esse arquivo não está entre os encontrados.' }
    e.path = path
    e.matches = []
    return editorInfo(path)
  })

  orca.panels.handle('tds.editor.read', async ({ offset }, { panel }) => {
    const e = entry(panel.id)
    if (!e.path) return { ok: false as const, message: 'O TDS não sabe qual arquivo é este.' }
    try {
      if (offset === 0 || !e.download) {
        const bytes = await readFile(e.path)
        e.download = { bytes, fp: fingerprint(bytes) }
      }
      const { bytes, fp } = e.download
      const end = Math.min(bytes.length, offset + EDITOR_CHUNK)
      const done = end >= bytes.length
      const data = bytes.subarray(offset, end).toString('base64')
      if (done) e.download = undefined
      return { ok: true as const, size: bytes.length, fp, data, done }
    } catch (err) {
      return { ok: false as const, message: `Não deu para ler ${basename(e.path)}: ${(err as Error).message}` }
    }
  })

  orca.panels.handle('tds.editor.stat', async (_input, { panel }) => {
    const path = editors.get(panel.id)?.path
    return { fp: path ? await fingerprintFile(path) : null }
  })

  orca.panels.handle('tds.editor.mirror', async ({ key }, { panel }) => {
    const path = editors.get(panel.id)?.path
    if (path) remember(mirrorKeys, keyId(key), path)
    return { ok: true as const }
  })

  orca.panels.handle('tds.editor.write', async ({ offset, data, size, base, last, force }, { panel }) => {
    const e = entry(panel.id)
    const path = e.path
    if (!path) return { ok: false as const, conflict: false, message: 'O TDS não sabe qual arquivo é este: não dá para gravar daqui.' }
    const fail = (message: string, conflict = false) => {
      e.upload = undefined
      editorWrites.set(path, { at: Date.now(), error: message })
      return { ok: false as const, conflict, message }
    }
    if (offset === 0) e.upload = { size, parts: [], got: 0 }
    if (!e.upload || offset !== e.upload.got) return fail('a gravação chegou fora de ordem; salve de novo.')
    const part = Buffer.from(data, 'base64')
    e.upload.parts.push(part)
    e.upload.got += part.length
    if (!last) return { ok: true as const }
    const bytes = Buffer.concat(e.upload.parts)
    e.upload = undefined
    if (bytes.length !== size) return fail('a gravação chegou incompleta; salve de novo.')
    if (!force && (await fingerprintFile(path)) !== base) {
      return fail(`${basename(path)} mudou no disco depois que foi aberto (git, agente ou outro editor). Recarregue ou grave o seu por cima.`, true)
    }
    try {
      await writeFile(path, bytes)
    } catch (err) {
      return fail(`não deu para gravar ${basename(path)}: ${(err as Error).message}`)
    }
    editorWrites.set(path, { at: Date.now() })
    remember(knownKeys, keyId(textKey(bytes.toString('utf8'))), path)
    return { ok: true as const, fp: fingerprint(bytes), compiling: await saved(path) }
  })

  orca.panels.handle('tds.editor.compile', async (_input, { panel }) => {
    const path = editors.get(panel.id)?.path
    if (!path) return { ok: false, message: 'O TDS não achou este arquivo nos workspaces abertos no ORCA.' }
    if (!ADVPL_SOURCE.test(path)) return { ok: false, message: 'Include (.ch/.th) não se compila sozinho: compile os fontes que o usam.' }
    if (!session) return { ok: false, message: 'Sem conexão: conecte-se a um ambiente no painel TDS Protheus.' }
    if (session.monitorOnly) return { ok: false, message: `${session.serverName} é só para monitorar: compilar fica bloqueado nele.` }
    if (path !== current) setCurrent(path)
    void compile([path])
    return { ok: true }
  })

  orca.panels.handle('tds.editor.focus', async (_input, { panel }) => {
    const path = editors.get(panel.id)?.path
    if (path && ADVPL_SOURCE.test(path) && path !== current) setCurrent(path)
    return { ok: true as const }
  })

  const recent = async (mode: ListMode): Promise<string[]> => {
    const v = await orca.storage.get(`recent:${mode}`).catch(() => null)
    return Array.isArray(v) ? (v.filter((x) => typeof x === 'string') as string[]) : []
  }

  orca.panels.handle('tds.fs.list', async ({ mode, path }) => {
    const rec = await recent(mode)
    const pl = places(mode, cwd, rec)
    try {
      let dir = path ? expandHome(path.trim()) : defaultDir(mode, cwd, rec)
      let select: string | undefined
      if (path && (await stat(dir).catch(() => null))?.isFile()) {
        select = resolve(dir)
        dir = dirname(select)
      }
      const l = await list(dir, mode)
      return { ok: true as const, ...l, ...(select ? { select } : {}), places: pl }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      const message = code === 'ENOENT' ? 'Pasta não encontrada.' : code === 'ENOTDIR' ? 'Isso não é uma pasta.' : code === 'EACCES' || code === 'EPERM' ? 'Sem permissão para abrir esta pasta.' : (e as Error).message
      return { ok: false as const, message, places: pl }
    }
  })

  orca.panels.handle('tds.fs.search', async ({ query, limit }) => (cwd ? search(cwd, query, limit ?? 200) : { files: [], truncated: false }))

  orca.panels.handle('tds.fs.stat', async ({ paths }) => statAll(paths))

  const PICK: Record<PickPurpose, { filters?: PickFilter[]; start: () => string | null }> = {
    patches: { filters: [{ name: 'Pacotes Protheus', patterns: ['*.ptm', '*.upd', '*.pak', '*.zip', '*.PTM', '*.UPD', '*.PAK', '*.ZIP'] }], start: () => userDir('DOWNLOAD') },
    includes: { start: () => cwd },
    ini: { filters: [{ name: 'appserver.ini', patterns: ['*.ini', '*.INI'] }], start: () => null },
    output: { start: () => userDir('DOWNLOAD') }
  }

  orca.panels.handle('tds.pick', async ({ id, kind, multiple, title, purpose }, { panel }) => {
    const conf = PICK[purpose]
    const key = `recent:pick:${purpose}`
    void (async () => {
      const last = await orca.storage.get(key).catch(() => null)
      const start = (typeof last === 'string' && last) || conf?.start() || homedir()
      const r = await pick({ kind, multiple, title, start, filters: conf?.filters }).catch((e) => ({ error: (e as Error).message }))
      if ('paths' in r) {
        const dir = dirname(r.paths[0])
        void orca.storage.set(key, dir).catch(() => undefined)
        orca.panels.post('tds.picked', { id, paths: r.paths }, { panel: panel.id })
      } else if ('cancelled' in r) orca.panels.post('tds.picked', { id, cancelled: true }, { panel: panel.id })
      else if ('unavailable' in r) orca.panels.post('tds.picked', { id, unavailable: true, message: r.message }, { panel: panel.id })
      else orca.panels.post('tds.picked', { id, message: r.error }, { panel: panel.id })
    })()
    return { started: true as const }
  })
}

export function deactivate(): void {
  // A conexão com o daemon fecha com o processo; a sessão continua no daemon para CLI e agentes.
}
