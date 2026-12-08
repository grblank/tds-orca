// Guardas de agentes do worker, sobre o host simulado do ORCA. Sem daemon: o motor fica "indisponível".
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { pick, pickCommands } from './dialogs'
import { gitChanged, search, statAll } from './files'
import * as main from './worker'

// Nunca encosta no daemon de verdade de quem roda os testes: socket numa pasta temporária vazia.
process.env.TDSO_HOME = mkdtempSync(join(tmpdir(), 'tdso-home-'))
process.env.TDSO_TDS_SERVERS = join(process.env.TDSO_HOME, 'servers.json')

const HOOKS = ['editor.save.before', 'agent.launch.before', 'agent.tool.before']
const NO_ENGINE = { enginePath: '/nao/existe/tdso', compileOnSave: false, markAgents: true }

test('marca todo agente lançado pelo ORCA com TDSO_CALLER=agent', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: NO_ENGINE }), hooks: HOOKS })
  const d = await worker.hooks.fire('agent.launch.before', {
    agent: 'claude',
    workspaceId: 'w1',
    workspaceKind: 'worktree',
    command: 'claude',
    env: { FOO: '1' }
  })
  assert.equal(d.kind, 'continue')
  if (d.kind === 'continue') {
    assert.equal(d.event.env.TDSO_CALLER, 'agent')
    assert.equal(d.event.env.TDSO_AGENT_NAME, 'claude')
    assert.equal(d.event.env.FOO, '1')
  }
  await worker.deactivate()
})

test('agente não pode se passar por pessoa no terminal', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: NO_ENGINE }), hooks: HOOKS })
  const d = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'w1',
    tool: 'Bash',
    input: { command: 'TDSO_CALLER=human tdso patch apply pacote.ptm --yes' }
  })
  assert.equal(d.kind, 'deny')
  await worker.deactivate()
})

test('comandos comuns de agentes passam', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: NO_ENGINE }), hooks: HOOKS })
  const d = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'w1',
    tool: 'Bash',
    input: { command: 'tdso compile src/MATA010.prw --json' }
  })
  assert.equal(d.kind, 'continue')
  await worker.deactivate()
})

test('salvar nunca é bloqueado, mesmo sem motor', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: { ...NO_ENGINE, compileOnSave: true } }), hooks: HOOKS })
  const d = await worker.hooks.fire('editor.save.before', { workspaceId: null, path: '/tmp/x.prw', languageId: 'advpl', text: '' })
  assert.equal(d.kind, 'continue')
  await worker.deactivate()
})

test('painel recebe o motor como indisponível, com instrução de instalação', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: NO_ENGINE }), hooks: HOOKS })
  const b = (await worker.request('tds.bootstrap')) as { engineOk: boolean; engineError?: string }
  assert.equal(b.engineOk, false)
  assert.match(b.engineError ?? '', /tdso/)
  await worker.deactivate()
})

test('agentes não leem os logins salvos do TDS nem do tds-orca', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: NO_ENGINE }), hooks: HOOKS })
  const tool = (tool: string, input: { [k: string]: string }) => worker.hooks.fire('agent.tool.before', { agent: 'claude', workspaceId: 'w1', tool, input })
  assert.equal((await tool('Read', { file_path: '/home/x/.totvsls/servers.json' })).kind, 'deny')
  assert.equal((await tool('Bash', { command: 'cat ~/.tds-orca/sessions.json' })).kind, 'deny')
  assert.equal((await tool('Read', { file_path: 'C:\\Users\\x\\.tds-orca\\servers.json' })).kind, 'deny')
  // O arquivo do projeto e o repositório do tds-orca seguem liberados.
  assert.equal((await tool('Read', { file_path: '/repo/fontes/tds-orca.yaml' })).kind, 'continue')
  assert.equal((await tool('Bash', { command: 'ls /home/x/Repositorios/tds-orca/engine' })).kind, 'continue')
  await worker.deactivate()
})

type Listing = { ok: boolean; path?: string; entries?: { name: string }[]; includes?: number; select?: string; message?: string }

test('seletor: pastas primeiro, pacotes do mais novo ao mais velho, sem ocultos', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tdso-fs-'))
  try {
    mkdirSync(join(dir, 'sub'))
    mkdirSync(join(dir, '.oculta'))
    writeFileSync(join(dir, 'velho.ptm'), 'x')
    utimesSync(join(dir, 'velho.ptm'), new Date(2020, 0, 1), new Date(2020, 0, 1))
    writeFileSync(join(dir, 'novo.PTM'), 'xx')
    writeFileSync(join(dir, 'leia.txt'), '')
    const worker = await mountWorker(main, { host: mockHost({ settings: NO_ENGINE }), hooks: HOOKS })
    const r = (await worker.request('tds.fs.list', { mode: 'patches', path: dir })) as Listing
    assert.equal(r.ok, true)
    assert.deepEqual(r.entries?.map((e) => e.name), ['sub', 'novo.PTM', 'velho.ptm'])
    // Colar o caminho de um arquivo abre a pasta dele com o arquivo marcado.
    const f = (await worker.request('tds.fs.list', { mode: 'patches', path: join(dir, 'velho.ptm') })) as Listing
    assert.equal(f.path, dir)
    assert.equal(f.select, join(dir, 'velho.ptm'))
    const missing = (await worker.request('tds.fs.list', { mode: 'patches', path: join(dir, 'nao-existe') })) as Listing
    assert.equal(missing.ok, false)
    await worker.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('seletor de pasta de include conta os .ch da pasta', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tdso-inc-'))
  try {
    for (const f of ['protheus.ch', 'totvs.ch', 'fwmvcdef.CH', 'leia.txt']) writeFileSync(join(dir, f), '')
    const worker = await mountWorker(main, { host: mockHost({ settings: NO_ENGINE }), hooks: HOOKS })
    const r = (await worker.request('tds.fs.list', { mode: 'folders', path: dir })) as Listing
    assert.equal(r.includes, 3)
    assert.deepEqual(r.entries, [])
    await worker.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('alterados no git: só fontes AdvPL/TLPP, sem os apagados', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tdso-git-'))
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
    git('init', '-q')
    mkdirSync(join(dir, 'fontes'))
    writeFileSync(join(dir, 'fontes', 'velho.prw'), 'x')
    writeFileSync(join(dir, 'fontes', 'sai.prw'), 'x')
    git('add', '.')
    git('commit', '-q', '-m', 'base')
    writeFileSync(join(dir, 'fontes', 'velho.prw'), 'y')
    writeFileSync(join(dir, 'fontes', 'novo fonte.tlpp'), 'x')
    writeFileSync(join(dir, 'leia.md'), 'x')
    rmSync(join(dir, 'fontes', 'sai.prw'))
    const files = (await gitChanged(dir)).map((f) => f.slice(dir.length + 1)).sort()
    assert.deepEqual(files, ['fontes/novo fonte.tlpp', 'fontes/velho.prw'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('diálogo nativo no Linux: zenity com pasta inicial, filtros e vários arquivos; kdialog de reserva', () => {
  const [z, k] = pickCommands(
    { kind: 'file', multiple: true, title: 'Pacotes', start: '/home/x/Downloads', filters: [{ name: 'Pacotes Protheus', patterns: ['*.ptm', '*.zip'] }] },
    'linux'
  )
  assert.equal(z.cmd, 'zenity')
  for (const a of ['--file-selection', '--title=Pacotes', '--multiple', '--filename=/home/x/Downloads/', '--file-filter=Pacotes Protheus | *.ptm *.zip']) {
    assert.ok(z.args.includes(a), `zenity sem ${a}: ${z.args.join(' ')}`)
  }
  assert.equal(k.cmd, 'kdialog')
  assert.ok(k.args.includes('--getopenfilename') && k.args.includes('--separate-output'))
  const [folder] = pickCommands({ kind: 'folder', title: 'Includes' }, 'linux')
  assert.ok(folder.args.includes('--directory'))
  assert.ok(!folder.args.some((a) => a.startsWith('--filename') || a.startsWith('--file-filter')))
})

test('diálogo nativo no macOS e no Windows, com aspas escapadas', () => {
  const [mac] = pickCommands({ kind: 'file', multiple: true, title: 'Pacotes "novos"', filters: [{ name: 'P', patterns: ['*.ptm'] }] }, 'darwin')
  assert.equal(mac.cmd, 'osascript')
  assert.match(mac.args[1], /choose file with prompt "Pacotes \\"novos\\""/)
  assert.match(mac.args[1], /of type \{"ptm"\}/)
  assert.match(mac.args[1], /with multiple selections allowed/)
  const [win] = pickCommands({ kind: 'folder', title: "Pasta d'include", start: 'C:\\fontes' }, 'win32')
  assert.equal(win.cmd, 'powershell.exe')
  assert.ok(win.args.includes('-STA'))
  const script = win.args[win.args.length - 1]
  assert.match(script, /FolderBrowserDialog/)
  assert.match(script, /'Pasta d''include'/)
  assert.match(script, /SelectedPath = 'C:\\fontes'/)
})

test('diálogo nativo: lê a escolha, entende o cancelar e avisa quando não há diálogo', async () => {
  if (process.platform === 'win32') return
  const bin = mkdtempSync(join(tmpdir(), 'tdso-bin-'))
  const path = process.env.PATH
  try {
    process.env.PATH = bin
    const none = await pick({ kind: 'file', title: 'x' })
    assert.ok('unavailable' in none, JSON.stringify(none))
    writeFileSync(join(bin, 'zenity'), '#!/bin/sh\nprintf "/a/um.ptm\\n/b/dois.zip\\n"\n', { mode: 0o755 })
    assert.deepEqual(await pick({ kind: 'file', multiple: true, title: 'x' }), { paths: ['/a/um.ptm', '/b/dois.zip'] })
    writeFileSync(join(bin, 'zenity'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    assert.deepEqual(await pick({ kind: 'file', title: 'x' }), { cancelled: true })
  } finally {
    process.env.PATH = path
    rmSync(bin, { recursive: true, force: true })
  }
})

test('painel pede o diálogo: a escolha chega por tds.picked e a próxima abre na mesma pasta', async () => {
  if (process.platform === 'win32') return
  const bin = mkdtempSync(join(tmpdir(), 'tdso-bin-'))
  const path = process.env.PATH
  try {
    process.env.PATH = bin
    writeFileSync(join(bin, 'zenity'), `#!/bin/sh\necho "CHAMADA $@" >> ${join(bin, 'args.log')}\necho /pacotes/novembro/um.ptm\n`, { mode: 0o755 })
    const worker = await mountWorker(main, { host: mockHost({ settings: NO_ENGINE }), hooks: HOOKS })
    const picked = async (id: string) => {
      for (let i = 0; i < 100 && !worker.posts.some((p) => p.event === 'tds.picked' && (p.payload as { id: string }).id === id); i++) await new Promise((r) => setTimeout(r, 20))
      return worker.posts.find((p) => p.event === 'tds.picked' && (p.payload as { id: string }).id === id)?.payload
    }
    assert.deepEqual(await worker.request('tds.pick', { id: 'p1', kind: 'file', multiple: true, title: 'Pacotes', purpose: 'patches' }), { started: true })
    assert.deepEqual(await picked('p1'), { id: 'p1', paths: ['/pacotes/novembro/um.ptm'] })
    await worker.request('tds.pick', { id: 'p2', kind: 'file', title: 'Pacotes', purpose: 'patches' })
    await picked('p2')
    // Cada chamada começa com CHAMADA (o --separator do modo múltiplo tem uma quebra de linha).
    const calls = readFileSync(join(bin, 'args.log'), 'utf8').split('CHAMADA ').filter(Boolean)
    assert.equal(calls.length, 2)
    assert.match(calls[1], /--filename=\/pacotes\/novembro\//)
    await worker.deactivate()
  } finally {
    process.env.PATH = path
    rmSync(bin, { recursive: true, force: true })
  }
})

test('busca de fontes pelo nome (sem ocultos nem node_modules) e dados dos pacotes escolhidos', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tdso-busca-'))
  try {
    for (const d of ['fat', 'com/sub', 'node_modules', '.git']) mkdirSync(join(dir, d), { recursive: true })
    for (const f of ['fat/MATA410X.prw', 'com/sub/mata410y.tlpp', 'node_modules/mata410z.prw', '.git/mata410w.prw', 'fat/mata410.txt']) writeFileSync(join(dir, f), 'x')
    const r = await search(dir, 'MATA410')
    assert.deepEqual(r.files.map((f) => f.name), ['MATA410X.prw', 'mata410y.tlpp'])
    assert.equal(r.truncated, false)
    const st = await statAll([join(dir, 'fat/MATA410X.prw'), join(dir, 'nao.ptm')])
    assert.equal(st[0].exists, true)
    assert.equal(st[0].size, 1)
    assert.equal(st[1].exists, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
