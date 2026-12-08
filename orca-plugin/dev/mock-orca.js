// Só para desenvolvimento: um window.orca de mentira, com dados fictícios, para abrir o painel num navegador
// (dev/preview.html) e tirar screenshots sem ORCA, daemon nem AppServer. Não é carregado pelo plugin.
;(function () {
  const params = new URLSearchParams(location.search)
  const theme = params.get('theme') === 'light' ? 'light' : 'dark'
  document.documentElement.classList.add(theme)
  if (params.get('tab')) localStorage.setItem('tds.tab', params.get('tab'))
  const offline = params.get('offline') === '1'
  const empty = params.get('empty') === '1'

  const listeners = new Map()
  const emit = (event, payload) => (listeners.get(event) ?? []).forEach((h) => h(payload))
  const later = (ms, fn) => setTimeout(fn, ms)

  const env = (name, tier, extra = {}) => ({
    name,
    tier,
    tierSource: tier ? 'user' : null,
    suggestedTier: null,
    agentAccess: tier === 'production' || !tier ? 'read' : 'compile',
    savedLogin: false,
    ...extra
  })
  const server = (id, name, address, port, envs, extra = {}) => ({
    id,
    name,
    type: 'totvs_server_protheus',
    address,
    port,
    buildVersion: '7.00.240223P',
    secure: false,
    includes: ['/ws/includes'],
    environments: envs,
    linkedWith: [],
    missingIncludes: [],
    origin: 'tdso',
    ...extra
  })
  const inventory = {
    projectRoot: '/ws/fontes',
    projectFile: null,
    servers: empty
      ? []
      : [
          server('a1', 'Homologação', '10.0.0.10', 1240, [env('homolog', 'homolog', { savedLogin: true, lastUser: 'admin' }), env('teste', 'development')], { group: 'Cliente A' }),
          server('a2', 'Produção', '10.0.0.11', 1240, [env('producao', 'production', { savedLogin: true }), env('producao_rest', null, { suggestedTier: 'production' })], { group: 'Cliente A' }),
          server('a3', 'Produção (monitor)', '10.0.0.12', 1200, [env('P12_PRD', 'production', { savedLogin: true })], { group: 'Cliente A', monitorOnly: true }),
          server('b1', 'Base TDS', '10.0.0.20', 5555, [env('P12', null)], { origin: 'tds', group: 'Cliente B', includes: [], missingIncludes: [] }),
          server('l1', 'Local', '127.0.0.1', 1234, [env('dev', 'development')], { group: 'Cliente B' })
        ],
    warnings: empty
      ? []
      : [
          { id: 'noinc:b1', kind: 'no-includes', servers: ['b1'], message: '"Base TDS" não tem pasta de include: a compilação vai falhar.' },
          { id: 'unclassified', kind: 'unclassified', servers: [], message: '2 ambiente(s) sem tipo (Produção/producao_rest, Base TDS/P12). Até você dizer o tipo, agentes tratam como produção.' }
        ]
  }
  const monitorSession = { serverId: 'a3', serverName: 'Produção (monitor)', address: '10.0.0.12', port: 1200, environment: 'P12_PRD', user: 'admin', build: '7.00.240223P', connectedAt: Date.now() - 600e3, tier: 'production', agentAccess: 'read', monitorOnly: true, via: 'saved-login' }
  let session = empty || params.get('connected') === '0'
    ? null
    : params.get('connected') === 'monitor'
    ? monitorSession
    : { serverId: 'a1', serverName: 'Homologação', address: '10.0.0.10', port: 1240, environment: 'homolog', user: 'admin', build: '7.00.240223P', connectedAt: Date.now() - 3600e3, tier: 'homolog', agentAccess: 'compile', via: 'saved-login' }
  const now = Date.now()
  const activity = [
    { at: now - 600e3, caller: { kind: 'human' }, op: 'session.connect', ok: true, summary: 'Homologação/homolog', ms: 900 },
    { at: now - 400e3, caller: { kind: 'agent', name: 'claude' }, op: 'compile', ok: true, summary: '3 fonte(s), 0 erro(s)', ms: 4200 },
    { at: now - 200e3, caller: { kind: 'agent', name: 'claude' }, op: 'rpo.defrag', ok: false, summary: 'Agentes têm acesso "compilar" em Homologação/homolog; desfragmentar pede "administrar".', ms: 1 },
    { at: now - 60e3, caller: { kind: 'cli' }, op: 'patch.info', ok: true, summary: 'pacote.ptm', ms: 300 }
  ]
  const users = [
    ['maria.souza', 'NB-FIN-01', 'SIGAFIN', '00:01:10', 512e6],
    ['joao.lima', 'DT-COM-07', 'SIGACOM', '00:12:40', 380e6],
    ['ana.paula', 'NB-FAT-03', 'SIGAFAT', '00:00:05', 645e6],
    ['', 'SRV-JOB', 'U_JOBNFE', '00:00:00', 120e6],
    ['carlos.r', 'DT-EST-02', 'SIGAEST', '01:30:00', 298e6],
    ['rest', 'SRV-REST', 'REST', '00:00:01', 95e6]
  ].map(([username, computerName, mainName, inactiveTime, memUsed], i) => ({
    username,
    computerName,
    threadId: 4100 + i * 7,
    server: '10.0.0.10',
    environment: 'homolog',
    mainName,
    loginTime: '08:0' + i,
    elapsedTime: '0' + i + ':10:00',
    inactiveTime,
    memUsed,
    clientType: 'SmartClient HTML'
  }))
  let locked = false
  const dir = (path, names) =>
    names.map((n) => ({ name: n.replace(/\/$/, ''), path: `${path}/${n.replace(/\/$/, '')}`, kind: n.endsWith('/') ? 'dir' : 'file' }))
  const tree = {
    '/ws/fontes': dir('/ws/fontes', ['compras/', 'faturamento/', 'includes/', 'rest/', 'MT100GRV.prw', 'U_IMPORTA.tlpp']),
    '/ws/fontes/faturamento': dir('/ws/fontes/faturamento', ['MATA410X.prw', 'MT410TOK.prw', 'FATR001.prw', 'fat.ch']),
    '/ws/fontes/compras': dir('/ws/fontes/compras', ['MT120OK.prw', 'COMR010.prw']),
    '/ws/fontes/rest': dir('/ws/fontes/rest', ['api.pedidos.tlpp', 'api.clientes.tlpp']),
    '/ws/fontes/includes': dir('/ws/fontes/includes', ['totvs.ch', 'protheus.ch'])
  }

  const ok = (result) => ({ ok: true, result })
  const calls = {
    status: () => ok({ session, busy: null }),
    inventory: () => ok(inventory),
    activity: () => ok(activity),
    'servers.suggestIncludes': () => ok([{ path: '/ws/includes', reason: 'usada por Homologação' }, { path: '/ws/fontes/includes', reason: '2 arquivo(s) .ch/.th no repositório' }]),
    'servers.validate': () => ok({ build: '7.00.240223P', secure: false }),
    'ini.read': () => ok({ environments: [{ name: 'homolog' }, { name: 'teste' }], tcpPort: 1240, services: [] }),
    doctor: () =>
      ok({
        ok: false,
        servers: 4,
        environments: 6,
        checks: [
          { status: 'ok', title: 'advpls 2.3.4' },
          { status: 'ok', title: 'TDS-VSCode: 1 servidor(es) lidos de ~/.totvsls/servers.json', detail: 'Só leitura: o tds-orca nunca altera esse arquivo.' },
          { status: 'warn', title: 'Projeto /ws/fontes sem tds-orca.yaml', fix: 'Compartilhe com a equipe (painel TDS → Compartilhar).' },
          { status: 'error', title: '"Base TDS" não tem pasta de include: a compilação vai falhar.' }
        ]
      }),
    'session.connect': (p) => {
      if (p.server === 'a2' && !p.password) return { ok: false, code: 'needs_password', message: 'Senha', data: { server: 'a2', environment: p.environment, user: 'admin' } }
      const s = inventory.servers.find((x) => x.id === p.server)
      const e = s.environments.find((x) => x.name === p.environment)
      session = { serverId: s.id, serverName: s.name, address: s.address, port: s.port, environment: e.name, user: p.user || 'admin', build: s.buildVersion, connectedAt: Date.now(), tier: e.tier, agentAccess: e.agentAccess, monitorOnly: !!s.monitorOnly, via: 'saved-login' }
      later(10, () => emit('tds.event', { type: 'session', session }))
      return ok(session)
    },
    'session.disconnect': () => {
      session = null
      later(10, () => emit('tds.event', { type: 'session', session: null }))
      return ok({ disconnected: true })
    },
    'environment.setTier': () => ok([]),
    'servers.setMonitorOnly': (p) => {
      const s = inventory.servers.find((x) => x.id === p.server)
      s.monitorOnly = p.on !== false
      if (session?.serverId === s.id) session = { ...session, monitorOnly: s.monitorOnly }
      later(10, () => (emit('tds.event', { type: 'inventory' }), emit('tds.event', { type: 'session', session })))
      return ok({ server: s.name, monitorOnly: s.monitorOnly })
    },
    'monitor.users': () => ok(users),
    'monitor.status': () => ok({ locked }),
    'monitor.lock': (p) => ((locked = p.lock), ok({ locked })),
    'monitor.message': (p) => ok({ sent: p.users.length, results: [] }),
    'monitor.kill': (p) => ok({ now: !!p.now, count: p.users.length, results: [] }),
    'server.info': () =>
      ok({ message: 'OK', serverInformations: { server: { serverDetectedType: 1, environmentDetectedType: 1 }, permissions: { operation: ['COMPILE', 'MONITOR'], text: ['Compilar', 'Monitor', 'Aplicar pacote'] } } }),
    'rpo.info': () =>
      ok({
        environment: 'homolog',
        rpoVersion: '120027',
        dateGeneration: '2026-11-30',
        rpoPatchs: [
          { dateFileApplication: '2026-12-01T10:20:00', typePatch: 1, buildFileApplication: '7.00.240223P', skipOld: false, programsApp: [{ name: 'MATA410.PRX', date: '2026-11-20' }, { name: 'MATXFUNA.PRX', date: '2026-11-20' }] },
          { dateFileApplication: '2026-11-15T08:00:00', typePatch: 13, buildFileApplication: '7.00.240223P', skipOld: true, programsApp: [{ name: 'U_IMPORTA.TLPP', date: '2026-11-14' }] }
        ]
      }),
    'rpo.objects': () => ok({ total: 3, items: [{ source: 'MATA410X.PRW', date: '01/12/2026 10:20', rpoStatus: 'O', sourceStatus: 'N' }, { source: 'MT410TOK.PRW', date: '30/11/2026 17:02', rpoStatus: 'O', sourceStatus: 'N' }, { source: 'U_IMPORTA.TLPP', date: '28/11/2026 09:44', rpoStatus: 'O', sourceStatus: 'N' }] }),
    'rpo.functions': () => ok({ total: 2, items: [{ function: 'U_MATA410X', source: 'MATA410X.PRW', line: 12 }, { function: 'U_IMPORTA', source: 'U_IMPORTA.TLPP', line: 30 }] }),
    'rpo.checkIntegrity': () => ok({ integrity: true, message: 'RPO íntegro.' }),
    'patch.info': () => ok([{ name: 'MATA410.PRX', date: '20/11/2026', size: 182340, type: 'PRX' }, { name: 'MATXFUNA.PRX', date: '20/11/2026', size: 99211, type: 'PRX' }]),
    'patch.validate': () => ok({ error: false, message: '', patchValidates: [{ file: 'MATXFUNA.PRX', datePatch: '20/11/2026', dateRpo: '25/11/2026' }] }),
    'patch.apply': (p) => ok({ ok: true, results: p.files.map((file) => ({ file, ok: true, message: 'Aplicado' })) })
  }
  const call = (method, params) => (calls[method] ? calls[method](params ?? {}) : ok(null))

  const handlers = {
    'tds.bootstrap': () =>
      offline
        ? { engineOk: false, engineError: 'spawn tdso ENOENT', status: null, inventory: null, activity: [], current: null, compileOnSave: false, cwd: null }
        : { engineOk: true, status: { session, busy: null }, inventory, activity, current: '/ws/fontes/faturamento/MATA410X.prw', compileOnSave: true, cwd: '/ws/fontes' },
    'tds.call': ({ method, params }) => call(method, params),
    'tds.start': ({ jobId, method, params }) => (later(400, () => emit('tds.result', { jobId, reply: call(method, params) })), { started: true }),
    'tds.compile': ({ files }) => {
      later(700, () =>
        emit('tds.compiled', {
          files,
          label: files.length === 1 ? files[0].split('/').pop() : `${files.length} itens`,
          at: Date.now(),
          result: {
            ok: false,
            errors: 2,
            warnings: 1,
            files: files.map((file) => ({ file, status: 'error', message: '' })),
            diagnostics: [
              { file: files[0], line: 42, column: 5, severity: 'error', message: "Variável 'cNumPed' não declarada" },
              { file: files[0], line: 87, column: 1, severity: 'error', message: 'Esperado ENDIF' },
              { file: files[0], line: 12, column: 9, severity: 'warning', message: "Variável 'nX' declarada e não usada" }
            ]
          }
        })
      )
      return { started: true }
    },
    'tds.changed': () => ({ files: ['/ws/fontes/faturamento/MATA410X.prw', '/ws/fontes/rest/api.pedidos.tlpp'], cwd: '/ws/fontes' }),
    'tds.open': () => ({ ok: true }),
    'tds.fs.list': ({ path }) => ({ ok: true, path, parent: null, entries: tree[path] ?? [], truncated: false, includes: 0, places: [] }),
    'tds.fs.search': ({ query }) => ({
      files: Object.values(tree)
        .flat()
        .filter((f) => f.kind === 'file' && f.name.toLowerCase().includes(query.toLowerCase())),
      truncated: false
    }),
    'tds.fs.stat': ({ paths }) => paths.map((path, i) => ({ path, exists: true, size: 1_200_000 * (i + 1), mtime: Date.now() - i * 86400e3 })),
    'tds.pick': ({ id, purpose }) => {
      const paths = { patches: ['/home/voce/Downloads/24-11-20-ATUALIZACAO_FAT.ptm', '/home/voce/Downloads/24-11-28-EXPEDICAO_CONTINUA.zip'], includes: ['/ws/includes'], ini: ['/srv/protheus/bin/appserver.ini'], output: ['/home/voce/Downloads'] }[purpose]
      later(300, () => emit('tds.picked', { id, paths }))
      return { started: true }
    }
  }

  const settings = { compileOnSave: true }
  window.orca = {
    api: { major: 1, minor: 8 },
    locale: 'pt-BR',
    plugin: {
      request: async (name, input) => {
        await new Promise((r) => setTimeout(r, 40))
        if (!handlers[name]) throw Object.assign(new Error(`unknown ${name}`), { code: 'unknown_method' })
        return handlers[name](input ?? {})
      },
      on: (event, handler) => {
        listeners.set(event, [...(listeners.get(event) ?? []), handler])
        return { dispose() {} }
      }
    },
    settings: {
      get: async (k) => (k ? settings[k] : settings),
      set: async (k, v) => void (settings[k] = v),
      onDidChange: () => ({ dispose() {} })
    },
    storage: { get: async () => null, set: async () => undefined, delete: async () => undefined, keys: async () => [], onDidChange: () => ({ dispose() {} }) },
    host: { call: async () => null },
    on: () => ({ dispose() {} })
  }
})()
