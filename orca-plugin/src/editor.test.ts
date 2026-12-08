// Editor TDS (cp1252): o codec, a ponte com o ORCA (mockEditorHost) ligada ao worker de verdade, e os hooks.
// Como no ORCA 1.4: o editor recebe o texto lido como UTF-8 (acento cp1252 vira U+FFFD); o worker acha o arquivo
// pela chave desse texto, lê e grava os bytes. Os fontes de teste são cp1252 escritos à mão (E7 = ç, E3 = ã,
// 80 = €, 93/94 = aspas curvas).
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockEditorHost, mockHost, mountWorker, test } from 'orca/testing'
import { asOrcaReads, decode, encode, textKey as textKeyJs, unrepresentable } from '../web/editor/cp1252.js'
import { start } from '../web/editor/session.js'
import { findByText, textKey } from './files'
import * as main from './worker'

process.env.TDSO_HOME ??= mkdtempSync(join(tmpdir(), 'tdso-home-'))
process.env.TDSO_TDS_SERVERS ??= join(process.env.TDSO_HOME, 'servers.json')

const HOOKS = ['editor.save.before', 'agent.launch.before', 'agent.tool.before']
const NO_ENGINE = { enginePath: '/nao/existe/tdso', compileOnSave: false, markAgents: true }

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))
/** "// Inclusão de função\r\nReturn "€ “x”"\r\n" em cp1252. */
const SOURCE = Uint8Array.from([
  ...ascii('// Inclus'), 0xe3, ...ascii('o de fun'), 0xe7, 0xe3, ...ascii('o\r\n'),
  ...ascii('Return "'), 0x80, 0x20, 0x93, ...ascii('x'), 0x94, ...ascii('"\r\n')
])
const SOURCE_TEXT = '// Inclusão de função\nReturn "€ “x”"\n'
/** O que o ORCA mostra deste arquivo (e entrega ao editor). */
const ORCA_TEXT = Buffer.from(SOURCE).toString('utf8')

const workspace = (ws: string, extra: { id: string; name: string; path: string }[] = []) =>
  mockHost({
    settings: NO_ENGINE,
    results: {
      'workspace.list': {
        workspaces: [{ id: 'w1', kind: 'folder', name: 'projeto', path: ws, branch: null, hostId: 'local' }, ...extra.map((w) => ({ ...w, kind: 'folder' as const, branch: null, hostId: 'local' }))],
        truncated: false
      },
      'workspace.readContext': { workspaceId: 'w1' }
    }
  })

test('cp1252: os 256 bytes voltam iguais (inclusive os que o cp1252 não define)', () => {
  const all = Uint8Array.from({ length: 256 }, (_, i) => i).filter((b) => b !== 0x0a && b !== 0x0d)
  const d = decode(all)
  assert.equal(d.encoding, 'cp1252')
  const back = encode(d.text, d.eol)
  assert.equal(back.lost, 0)
  assert.deepEqual([...back.bytes], [...all])
})

test('cp1252: acentos, euro e aspas curvas; CRLF preservado', () => {
  const d = decode(SOURCE)
  assert.equal(d.encoding, 'cp1252')
  assert.equal(d.eol, '\r\n')
  assert.equal(d.mixedEol, false)
  assert.equal(d.text, SOURCE_TEXT)
  assert.deepEqual([...encode(d.text, d.eol).bytes], [...SOURCE])
})

test('arquivo em UTF-8 é reconhecido e grava em cp1252', () => {
  const utf8 = new TextEncoder().encode('ação\n')
  const d = decode(utf8)
  assert.equal(d.encoding, 'utf-8')
  assert.equal(d.text, 'ação\n')
  assert.equal(d.eol, '\n')
  assert.deepEqual([...encode(d.text, d.eol).bytes], [0x61, 0xe7, 0xe3, 0x6f, 0x0a])
  // Com BOM também; e "na verdade é cp1252" lê os mesmos bytes sem mexer neles.
  const bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8])
  assert.equal(decode(bom).encoding, 'utf-8')
  assert.equal(decode(bom).bom, true)
  const forced = decode(utf8, 'cp1252')
  assert.equal(forced.encoding, 'cp1252')
  assert.deepEqual([...encode(forced.text, forced.eol).bytes], [...utf8])
})

test('fim de linha: LF, CRLF e misturado', () => {
  assert.equal(decode(Uint8Array.from(ascii('a\nb\n'))).eol, '\n')
  assert.equal(decode(Uint8Array.from(ascii('a\r\nb\r\n'))).eol, '\r\n')
  assert.equal(decode(Uint8Array.from(ascii('a'))).eol, '\r\n')
  const mixed = decode(Uint8Array.from(ascii('a\r\nb\r\nc\n')))
  assert.equal(mixed.mixedEol, true)
  assert.equal(mixed.eol, '\r\n')
  assert.equal(mixed.text, 'a\nb\nc\n')
})

test('caractere fora do cp1252 vira "?" e é apontado', () => {
  const text = 'x → 🙂 ç'
  const r = encode(text, '\n')
  assert.equal(r.lost, 2)
  assert.deepEqual([...r.bytes], [0x78, 0x20, 0x3f, 0x20, 0x3f, 0x20, 0xe7])
  assert.deepEqual(
    unrepresentable(text).map((u) => u.ch),
    ['→', '🙂']
  )
})

test('chave do texto: igual no editor e no worker; o editor lê como o ORCA (Node) lê', () => {
  // Bytes cp1252 comuns e sequências que parecem UTF-8 pela metade: o TextDecoder do frame e o Buffer do Node
  // (que o ORCA usa) trocam pelos mesmos U+FFFD.
  const samples = [SOURCE, Uint8Array.from([0xc3, 0x41, 0xe3, 0xa7, 0x20, 0xf0, 0x9f, 0x41, 0xed, 0xa0, 0x80, 0xc3, 0xa9]), new TextEncoder().encode('ação 🙂\r\n')]
  for (let i = 0; i < 200; i++) samples.push(Uint8Array.from({ length: 64 }, (_, j) => (i * 131 + j * 197) % 256))
  for (const bytes of samples) {
    const node = Buffer.from(bytes).toString('utf8')
    assert.equal(asOrcaReads(bytes), node)
    assert.deepEqual(textKeyJs(node), textKey(node))
  }
  const k = textKey(ORCA_TEXT)
  assert.equal(k.k, 6, 'seis bytes cp1252 viram U+FFFD')
  assert.ok(SOURCE.length >= k.base + k.k && SOURCE.length <= k.base + 3 * k.k)
})

test('worker acha o arquivo pelo texto que o ORCA mostra; prefere o workspace em foco; diz quando não acha', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'tds-ws-'))
  const wt = mkdtempSync(join(tmpdir(), 'tds-wt-'))
  try {
    mkdirSync(join(ws, 'src'))
    writeFileSync(join(ws, 'src', 'MATA010.prw'), SOURCE)
    writeFileSync(join(ws, 'OUTRO.prw'), Uint8Array.from(ascii('Return\r\n')))
    writeFileSync(join(wt, 'MATA010.prw'), SOURCE) // outra worktree, mesmo conteúdo
    assert.deepEqual(await findByText([ws], textKey(ORCA_TEXT)), [join(ws, 'src', 'MATA010.prw')])
    assert.deepEqual(await findByText([ws], textKey(ORCA_TEXT.replace(/\r\n/g, '\n'))), [join(ws, 'src', 'MATA010.prw')], 'CRLF trocado por LF')
    assert.deepEqual(await findByText([ws], textKey('outro texto')), [])

    const worker = await mountWorker(main, { host: workspace(ws, [{ id: 'w2', name: 'projeto-wt', path: wt }]) })
    await new Promise((r) => setTimeout(r, 50))
    const open = (await worker.request('tds.editor.open', { key: textKey(ORCA_TEXT) }, { panel: 'e1' })) as { path: string; rel: string; matches: unknown[] }
    assert.equal(open.path, join(ws, 'src', 'MATA010.prw'), 'o workspace em foco ganha da outra worktree')
    assert.equal(open.rel, 'projeto/src/MATA010.prw')

    // Dois arquivos iguais no mesmo workspace: a pessoa escolhe.
    writeFileSync(join(ws, 'COPIA.prw'), SOURCE)
    const amb = (await worker.request('tds.editor.open', { key: textKey(ORCA_TEXT) }, { panel: 'e2' })) as { path: string | null; matches: { path: string }[] }
    assert.equal(amb.path, join(ws, 'src', 'MATA010.prw'), 'a busca anterior ficou no cache')
    const fresh = (await worker.request('tds.editor.open', { key: textKey(ORCA_TEXT.replace(/\r\n/g, '\n')) }, { panel: 'e3' })) as { path: string | null; matches: { path: string }[] }
    assert.equal(fresh.path, null)
    assert.equal(fresh.matches.length, 2)
    const use = (await worker.request('tds.editor.use', { path: join(ws, 'COPIA.prw') }, { panel: 'e3' })) as { path: string }
    assert.equal(use.path, join(ws, 'COPIA.prw'))
    const bad = (await worker.request('tds.editor.use', { path: '/etc/passwd' }, { panel: 'e3' })) as { path: string | null }
    assert.equal(bad.path, null, 'só um dos achados')

    const none = (await worker.request('tds.editor.open', { key: textKey('// não existe\r\n') }, { panel: 'e4' })) as { path: string | null; matches: unknown[] }
    assert.equal(none.path, null)
    assert.equal(none.matches.length, 0)
    const read = (await worker.request('tds.editor.read', { offset: 0 }, { panel: 'e4' })) as { ok: boolean }
    assert.equal(read.ok, false, 'sem arquivo achado, nada se lê')
    await worker.deactivate()
  } finally {
    rmSync(ws, { recursive: true, force: true })
    rmSync(wt, { recursive: true, force: true })
  }
})

test('editor: abre em cp1252, marca a aba do ORCA como não salva e o Ctrl+S grava cp1252 pelo worker', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'tds-ed-'))
  const file = join(ws, 'MATA010.prw')
  try {
    writeFileSync(file, SOURCE)
    const worker = await mountWorker(main, { host: workspace(ws), hooks: HOOKS })
    await new Promise((r) => setTimeout(r, 50))
    const host = mockEditorHost({ text: ORCA_TEXT })
    const request = (name: string, input: object) => worker.request(name as any, input as any, { panel: 'ed' })
    const ed = await start({ request, mirrorMs: 0 })
    const opened = await ed.identify()
    assert.equal(opened.status, 'found')
    if (opened.status !== 'found') return
    assert.equal(opened.text, SOURCE_TEXT, 'acentos, euro e aspas certos')
    assert.equal(opened.saved.eol, '\r\n')
    assert.equal(ed.file?.path, file)

    // Editar: o documento do ORCA recebe o texto de verdade (a aba dele fica "não salva").
    const edited = SOURCE_TEXT.replace('função', 'função nova')
    ed.mirror(edited, '\r\n')
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(host.text, edited.replace(/\n/g, '\r\n'))

    // Ctrl+S: o ORCA pede flush; o documento volta ao que o ORCA leu e o worker grava os bytes cp1252.
    globalThis.orca.on('editor.flush', async () => {
      const r = await ed.save(edited, '\r\n')
      assert.equal(r.ok, true, r.message)
    })
    await host.flush()
    assert.equal(host.text, ORCA_TEXT, 'para o ORCA, nada a gravar')
    const want = [...SOURCE.slice(0, 21), ...ascii(' nova'), ...SOURCE.slice(21)]
    assert.deepEqual([...readFileSync(file)], want)
    assert.ok(worker.posts.some((p) => p.event === 'tds.current' && (p.payload as { file: string }).file === file), 'virou o fonte atual')

    // O ORCA tenta regravar logo depois: o hook barra sem estragar nada.
    const again = await worker.hooks.fire('editor.save.before', { workspaceId: 'w1', path: 'MATA010.prw', text: ORCA_TEXT })
    assert.equal(again.kind, 'deny')
    if (again.kind === 'deny') assert.match(again.reason, /já gravou/)
    // Ctrl+S sem alterações (o ORCA mandaria o texto com �): barrado, com o motivo certo.
    const clean = await worker.hooks.fire('editor.save.before', { workspaceId: 'w1', path: 'MATA010.prw', text: Buffer.from(want).toString('utf8') })
    assert.equal(clean.kind, 'deny')
    if (clean.kind === 'deny') assert.match(clean.reason, /não há alterações/)

    // O ORCA relê o disco depois da gravação: não é mudança de fora.
    const events: string[] = []
    ed.onOutside((o) => events.push(o.kind))
    host.replace(Buffer.from(want).toString('utf8'))
    await new Promise((r) => setTimeout(r, 50))
    assert.deepEqual(events, [])

    // Um agente muda o arquivo (tds_source_edit): o editor recarrega do disco.
    writeFileSync(file, Uint8Array.from([...want, ...ascii('// fim\r\n')]))
    host.replace(Buffer.from(readFileSync(file)).toString('utf8'))
    await new Promise((r) => setTimeout(r, 50))
    assert.deepEqual(events, ['disk'])

    // Sem conexão, compilar explica.
    const c = (await worker.request('tds.editor.compile', {}, { panel: 'ed' })) as { ok: boolean; message?: string }
    assert.equal(c.ok, false)
    assert.match(c.message ?? '', /Sem conexão/)
    host.dispose()
    await worker.deactivate()
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('editor: não grava por cima de mudança no disco (a não ser que a pessoa mande); arquivo grande vai em pedaços', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'tds-big-'))
  const file = join(ws, 'GRANDE.tlpp')
  try {
    // ~150 KB com acentos: mais de um pedaço de 40 KB na leitura e na gravação.
    const lineBytes = Uint8Array.from([...ascii('cDesc := "A'), 0xe7, 0xe3, ...ascii('o de inclus'), 0xe3, ...ascii('o" // ok\r\n')])
    const big = new Uint8Array(lineBytes.length * 4000)
    for (let i = 0; i < 4000; i++) big.set(lineBytes, i * lineBytes.length)
    writeFileSync(file, big)
    const worker = await mountWorker(main, { host: workspace(ws), hooks: HOOKS })
    await new Promise((r) => setTimeout(r, 50))
    const host = mockEditorHost({ text: Buffer.from(big).toString('utf8') })
    const ed = await start({ request: (n, i) => worker.request(n as any, i as any, { panel: 'big' }), mirrorMs: 0 })
    const opened = await ed.identify()
    assert.equal(opened.status, 'found')
    if (opened.status !== 'found') return
    assert.equal(opened.saved.text.split('\n')[3999], 'cDesc := "Ação de inclusão" // ok')
    const next = opened.saved.text + 'Return .T.\n'

    // Alguém grava o arquivo enquanto ele está aberto: o Ctrl+S não passa por cima.
    writeFileSync(file, Uint8Array.from([...big, ...ascii('// git pull\r\n')]))
    const r1 = await ed.save(next, '\r\n')
    assert.equal(r1.ok, false)
    assert.equal(r1.conflict, true)
    assert.match(r1.message ?? '', /mudou no disco/)
    assert.equal(host.text, next.replace(/\n/g, '\r\n'), 'a aba do ORCA continua não salva')
    const hook = await worker.hooks.fire('editor.save.before', { workspaceId: 'w1', path: 'GRANDE.tlpp', text: host.text ?? '' })
    assert.equal(hook.kind, 'deny', 'o ORCA não grava o espelho')
    if (hook.kind === 'deny') assert.match(hook.reason, /mudou no disco/)

    // "Manter as minhas": grava por cima.
    const r2 = await ed.save(next, '\r\n', { force: true })
    assert.equal(r2.ok, true, r2.message)
    assert.deepEqual([...readFileSync(file)], [...big, ...ascii('Return .T.\r\n')])
    host.dispose()
    await worker.deactivate()
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('visão Source do ORCA não grava fonte cp1252 em UTF-8', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: NO_ENGINE }), hooks: HOOKS })
  const save = (path: string, text: string) => worker.hooks.fire('editor.save.before', { workspaceId: null, path, languageId: 'advpl', text })
  const lost = await save('/ws/MATA010.prw', 'User Function x() // inclus�o')
  assert.equal(lost.kind, 'deny')
  if (lost.kind === 'deny') assert.match(lost.reason, /TDS \(cp1252\)/)
  assert.equal((await save('/ws/MATA010.TLPP', 'cNome := "ação"')).kind, 'deny')
  assert.equal((await save('/ws/include.ch', '#define X "ç"')).kind, 'deny')
  assert.equal((await save('/ws/MATA010.prw', 'Return .T.')).kind, 'continue')
  assert.equal((await save('/ws/MATA010.prw', '﻿cNome := "ação"')).kind, 'continue')
  assert.equal((await save('/ws/notas.md', 'ação')).kind, 'continue')
  await worker.deactivate()

  const off = await mountWorker(main, { host: mockHost({ settings: { ...NO_ENGINE, guardEncoding: false } }), hooks: HOOKS })
  assert.equal((await off.hooks.fire('editor.save.before', { workspaceId: null, path: '/ws/a.prw', text: 'ação' })).kind, 'continue')
  await off.deactivate()
})

test('agentes não gravam fonte cp1252 com as ferramentas deles (UTF-8); o MCP tds é o caminho', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'tds-agent-'))
  try {
    const cp = join(ws, 'MATA010.prw')
    const ascii7 = join(ws, 'ASCII.prw')
    writeFileSync(cp, SOURCE)
    writeFileSync(ascii7, Uint8Array.from(ascii('Return .T.\r\n')))
    const worker = await mountWorker(main, { host: mockHost({ settings: NO_ENGINE }), hooks: HOOKS })
    const tool = (name: string, input: Record<string, unknown>) => worker.hooks.fire('agent.tool.before', { agent: 'claude', workspaceId: null, tool: name, input: input as any })

    const edit = await tool('Edit', { file_path: cp, old_string: 'Return', new_string: 'Return .F.' })
    assert.equal(edit.kind, 'deny')
    if (edit.kind === 'deny') assert.match(edit.reason, /tds_source_edit/)
    assert.equal((await tool('apply_patch', { input: `*** Begin Patch\n*** Update File: ${cp}\n@@\n-Return\n+Return .F.\n*** End Patch` })).kind, 'deny')
    assert.equal((await tool('Write', { file_path: join(ws, 'NOVO.tlpp'), content: 'cNome := "ação"' })).kind, 'deny', 'acento iria em UTF-8')
    assert.equal((await tool('Edit', { file_path: ascii7, old_string: '.T.', new_string: '.F.' })).kind, 'continue', 'ASCII puro não tem o que estragar')
    assert.equal((await tool('Write', { file_path: join(ws, 'NOVO.tlpp'), content: 'Return Nil' })).kind, 'continue')
    assert.equal((await tool('Edit', { file_path: join(ws, 'notas.md'), old_string: 'a', new_string: 'ação' })).kind, 'continue')
    assert.equal((await tool('mcp__tds__tds_source_edit', { file: cp, old_string: 'Return', new_string: 'Return .F.' })).kind, 'continue')
    assert.equal((await tool('Read', { file_path: cp })).kind, 'continue')
    await worker.deactivate()

    const off = await mountWorker(main, { host: mockHost({ settings: { ...NO_ENGINE, guardEncoding: false } }), hooks: HOOKS })
    assert.equal((await off.hooks.fire('agent.tool.before', { agent: 'claude', workspaceId: null, tool: 'Edit', input: { file_path: cp, old_string: 'a', new_string: 'b' } })).kind, 'continue')
    await off.deactivate()
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
