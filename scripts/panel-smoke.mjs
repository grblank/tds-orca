#!/usr/bin/env node
// Teste de fumaça do painel e do editor cp1252 (orca-plugin/web): abre dev/preview.html e dev/editor-preview.html
// num Chrome headless, com o window.orca de mentira (dev/mock-orca.js, dev/mock-editor.js), em cada aba e em alguns
// fluxos, e falha se faltar texto, se o HTML não tiver o esperado (3º item, regex) ou se houver erro de JS.
// Sem Chrome/Chromium na máquina, avisa e sai sem falhar. Uso: npm run test:panel
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..', 'orca-plugin')
const CASES = [
  ['tab=servers', ['Novo servidor', 'homolog', 'Para resolver', 'só monitorar']],
  ['tab=servers&theme=light&do=@ctx:producao_rest', ['Tipo do ambiente', 'Remover ambiente']],
  ['tab=servers&do=Novo servidor>Ler appserver.ini', ['Pastas de include', 'porta 1240']],
  ['tab=servers&connected=0&do=@dbl:producao', ['Entrar no Protheus', 'Lembrar o login']],
  ['tab=sources', ['MATA410X.prw', 'Compilar ao salvar', 'Workspace']],
  ['tab=sources&do=Compilar', ['cNumPed', 'linha 42']],
  ['tab=patches', ['Escolher pacotes']],
  ['tab=patches&do=Escolher pacotes>Validar', ['24-11-20-ATUALIZACAO_FAT.ptm', 'mais antigo']],
  ['tab=rpo&do=Buscar', ['Informações do RPO', 'Desfragmentar', 'MT410TOK.PRW']],
  ['tab=monitor&do=maria.souza', ['maria.souza', 'Bloquear novas', 'Derrubar']],
  ['tab=monitor&do=Informações do servidor>Ler informações', ['Tipo detectado', 'Protheus', 'Aplicar pacote']],
  ['tab=agents', ['O que agentes podem fazer', 'rpo.defrag']],
  ['offline=1', ['não respondeu', 'Tentar de novo']],
  ['empty=1&tab=servers', ['Nenhum servidor cadastrado']],
  // Servidor "só monitorar": conectar abre o Monitor; Fontes, Pacotes e RPO avisam e não deixam alterar.
  ['tab=servers&connected=0&do=@dbl:P12_PRD', ['maria.souza', 'só monitorar', 'Produção (monitor)']],
  ['tab=sources&connected=monitor', ['é só para monitorar', 'Abrir o Monitor', 'Compilar e apagar do RPO fica bloqueado']],
  ['tab=patches&connected=monitor', ['Aplicar pacote fica bloqueado']],
  ['tab=rpo&connected=monitor', ['Apagar, revalidar e desfragmentar fica bloqueado', 'Informações do RPO']],
  ['tab=servers&do=Novo servidor', ['Só monitorar', 'bloqueia compilar']],
  // Editor TDS (cp1252), com dev/fixtures/MATA010X.prw (cp1252, CRLF). Como no ORCA, o documento chega como texto
  // UTF-8 (acentos viram U+FFFD) e o worker (de mentira) acha o arquivo, lê e grava os bytes.
  ['editor:do=Compilar', ['Inclusão e alteração', 'código “padrão”', 'Preço: €', 'cp1252', 'CRLF', 'MATA010X.prw', 'not declared', '1 erro']],
  // Editar marca a aba do ORCA como não salva (espelho); o Ctrl+S grava E7 (ç em cp1252), mantém o CRLF e volta a aba.
  ['editor:do=@line:13>@type: // ç', ['● não salvo'], /data-orca-dirty="1"/],
  ['editor:do=@line:13>@type: // ç>@save', ['cp1252'], /data-saved="[0-9a-f]*9370616472e36f9422202f2f20e70d0a094c6f63616c[^"]*" data-orca-dirty="0"|data-orca-dirty="0" data-saved="[0-9a-f]*9370616472e36f9422202f2f20e70d0a094c6f63616c/],
  ['editor:theme=light&do=@line:13>@type: →', ['1 caractere fora do cp1252']],
  ['editor:do=@line:13>@type: →>@save', ['foi gravado como "?"'], /data-saved="[0-9a-f]*9422203f0d0a/],
  ['editor:utf8=1', ['Arquivo em UTF-8', 'Converter para cp1252', 'Inclusão']],
  ['editor:utf8=1&do=Converter para cp1252>@save', ['cp1252'], /data-saved="[0-9a-f]*496e636c7573e36f/],
  ['editor:found=0', ['não achou este arquivo', 'somente leitura', 'fora do workspace', 'Procurar de novo']],
  ['editor:found=2', ['Este conteúdo está em 2 arquivos', 'projeto-wt/src/MATA010X.prw']],
  ['editor:found=2&do=projeto/src/MATA010X.prw', ['Inclusão e alteração', 'cp1252', 'MATA010X.prw']],
  ['editor:conflict=1&do=@line:13>@type: x>@save', ['O arquivo mudou no disco', 'Recarregar do disco', 'Manter as minhas']],
  ['editor:connected=0&do=Compilar', ['Sem conexão']]
]
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' }

function findChrome() {
  const names = [process.env.CHROME, 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].filter(Boolean)
  const dirs = (process.env.PATH ?? '').split(':')
  for (const n of names) {
    if (n.includes('/') && existsSync(n)) return n
    for (const d of dirs) if (existsSync(join(d, n))) return join(d, n)
  }
  return null
}

const chrome = findChrome()
if (!chrome) {
  console.log('panel-smoke: Chrome/Chromium não encontrado; pulando (defina CHROME=/caminho/do/chrome).')
  process.exit(0)
}

const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '')
  const file = join(ROOT, path)
  if (!file.startsWith(ROOT) || !existsSync(file)) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(readFileSync(file))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const profile = mkdtempSync(join(tmpdir(), 'tds-panel-smoke-'))

const dump = (query) => {
  const editor = query.startsWith('editor:')
  const url = editor ? `dev/editor-preview.html?${query.slice(7)}` : `dev/preview.html?${query}`
  return new Promise((done) =>
    execFile(
      chrome,
      ['--headless=new', '--disable-gpu', '--no-sandbox', `--user-data-dir=${profile}`, `--window-size=${editor ? '1000,700' : '420,1000'}`, '--virtual-time-budget=6000', '--dump-dom', `http://127.0.0.1:${port}/${url}`],
      { timeout: 60_000, maxBuffer: 32 << 20, cwd: profile },
      (err, out) => done(err && !out ? `ERRO ${err.message}` : out)
    )
  )
}

let failed = 0
for (const [query, expect, raw] of CASES) {
  const dom = await dump(query)
  const text = dom.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  const missing = expect.filter((t) => !text.includes(t))
  if (raw && !raw.test(dom)) missing.push(`HTML ${raw}`)
  const errors = /<pre id="dev-errors">([\s\S]*?)<\/pre>/.exec(dom)?.[1]
  if (missing.length || errors) {
    failed++
    console.log(`not ok - ${query}`)
    if (missing.length) console.log(`  faltou: ${missing.join(' | ')}`)
    if (errors) console.log(`  erros: ${errors.trim()}`)
  } else console.log(`ok - ${query}`)
}
server.close()
rmSync(profile, { recursive: true, force: true })
console.log(failed ? `\n${failed} de ${CASES.length} falharam` : `\n${CASES.length} cenários ok`)
process.exit(failed ? 1 : 0)
