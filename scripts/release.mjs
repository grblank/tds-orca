#!/usr/bin/env node
// Publicação do tds-orca. Não faz commit, tag, push nem npm publish: imprime o que rodar.
//
//   node scripts/release.mjs version 0.2.0   versão nova no plugin e no motor
//   node scripts/release.mjs version 0.1.1 --plugin-only   só o plugin (capa, textos, painel): o motor fica
//   node scripts/release.mjs catalog         acrescenta a versão do HEAD ao orca-catalog.json (depois do commit)
//   node scripts/release.mjs check           o que falta para publicar
//
// Passo a passo em docs/PUBLICAR.md.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const at = (p) => join(root, p)
const MANIFEST = at('orca-plugin/orca-plugin.json')
const ENGINE = at('engine/package.json')
const CATALOG = at('orca-catalog.json')
const PLUGIN_DIR = 'orca-plugin'

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))
const writeJson = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2) + '\n')
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts }).trim()
const fail = (msg) => {
  console.error(`release: ${msg}`)
  process.exit(1)
}

function origin() {
  let url = ''
  try {
    url = run('git', ['remote', 'get-url', 'origin'])
  } catch {
    fail('o repositório não tem remote "origin". Crie o repositório no GitHub e rode: git remote add origin <url>')
  }
  const m = url.match(/github\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/)
  if (!m) fail(`origin não é um repositório do GitHub: ${url}`)
  return { owner: m[1], repo: m[2], https: `https://github.com/${m[1]}/${m[2]}.git` }
}

function setVersion(version, pluginOnly) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) fail('use: node scripts/release.mjs version 1.2.3 [--plugin-only]')
  const manifest = readJson(MANIFEST)
  const before = manifest.version
  manifest.version = version
  writeJson(MANIFEST, manifest)
  if (!pluginOnly) {
    const engine = readJson(ENGINE)
    engine.version = version
    writeJson(ENGINE, engine)
    // package-lock.json guarda a versão do workspace; o npm acerta sem baixar nada.
    run('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { stdio: 'pipe' })
  }
  const where = pluginOnly ? 'orca-plugin/orca-plugin.json (o motor fica como está)' : 'orca-plugin/orca-plugin.json, engine/package.json e package-lock.json'
  console.log(`versão ${before} → ${version} em ${where}

Agora:
  npm test && npm run test:plugin && npm run test:panel
  orca plugin validate ./orca-plugin
  git add -A && git commit -m "tds-orca ${version}"
  node scripts/release.mjs catalog`)
}

function addToCatalog() {
  const { owner, https } = origin()
  const manifest = readJson(MANIFEST)
  let out
  try {
    out = run('orca', ['plugin', 'release-entry', PLUGIN_DIR, '--json'], { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    out = String(e.stdout ?? '')
    if (!out) fail(`orca plugin release-entry falhou: ${e.message}`)
  }
  const res = JSON.parse(out)
  const data = res.ok ? res.result : res.error?.data
  if (!data?.entry) fail(data?.note ?? res.error?.message ?? 'orca plugin release-entry não devolveu a versão')
  if (data.note) fail(`${data.note} (orca plugin release-entry)`)
  if (data.ownerWarning) console.warn(`aviso: ${data.ownerWarning}`)
  const entry = data.entry
  if (entry.version !== manifest.version) fail(`o HEAD tem a versão ${entry.version}, o manifesto ${manifest.version}: faça o commit primeiro`)

  const catalog = existsSync(CATALOG)
    ? readJson(CATALOG)
    : {
        $schema: 'https://raw.githubusercontent.com/stablyai/orca/main/schemas/plugins/orca-catalog.v2.schema.json',
        catalogVersion: 2,
        name: 'tds-orca',
        owner,
        plugins: []
      }
  const id = `${owner.toLowerCase()}.${manifest.id}`
  let plugin = catalog.plugins.find((p) => p.id === id)
  if (!plugin) {
    plugin = {
      id,
      source: { kind: 'git', url: https, ref: 'main', path: data.sourcePath ?? PLUGIN_DIR },
      description: manifest.description,
      categories: ['languages'],
      releases: []
    }
    catalog.plugins.push(plugin)
  }
  const same = plugin.releases.find((r) => r.version === entry.version)
  if (same && same.commit !== entry.commit) {
    fail(`a versão ${entry.version} já está no catálogo com outro commit. Versão publicada não muda: suba a versão (node scripts/release.mjs version x.y.z).`)
  }
  if (!same) plugin.releases.unshift(entry)
  plugin.description = manifest.description
  writeJson(CATALOG, catalog)
  try {
    run('orca', ['plugin', 'validate', CATALOG, '--json'], { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    fail(`orca-catalog.json não validou:\n${e.stdout ?? e.message}`)
  }
  const v = entry.version
  console.log(`${same ? 'já estava' : 'acrescentada'}: ${id} ${v} (commit ${entry.commit.slice(0, 7)}) em orca-catalog.json

Agora:
  git add orca-catalog.json && git commit -m "catálogo: tds ${v}"
  git tag -a v${v} -m "tds-orca ${v}"
  git push origin main v${v}
  npm publish -w engine --access public       # o motor (tdso) no npm, mesma versão

Na primeira vez também: gh repo edit --add-topic orca-plugin`)
}

function check() {
  const problems = []
  const manifest = readJson(MANIFEST)
  const engine = readJson(ENGINE)
  if (manifest.version !== engine.version) console.log(`aviso: plugin ${manifest.version}, motor ${engine.version} (ok se o motor não mudou)`)
  origin() // sem origin no GitHub, para aqui com a instrução
  for (const f of ['LICENSE', 'NOTICE']) {
    if (!existsSync(at(`${PLUGIN_DIR}/${f}`)) || readFileSync(at(f), 'utf8') !== readFileSync(at(`${PLUGIN_DIR}/${f}`), 'utf8')) {
      problems.push(`${PLUGIN_DIR}/${f} difere de ${f} na raiz: cp ${f} ${PLUGIN_DIR}/`)
    }
  }
  const dirty = run('git', ['status', '--porcelain'])
  if (dirty) problems.push('há alterações sem commit')
  const tag = `v${manifest.version}`
  if (run('git', ['tag', '--list', tag])) problems.push(`a tag ${tag} já existe: suba a versão`)
  try {
    run('orca', ['plugin', 'validate', PLUGIN_DIR, '--json'], { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch {
    problems.push('orca plugin validate ./orca-plugin falhou')
  }
  console.log(problems.length ? problems.map((p) => `- ${p}`).join('\n') : `pronto para publicar ${tag}`)
  process.exit(problems.length ? 1 : 0)
}

const [cmd, arg] = process.argv.slice(2)
if (cmd === 'version') setVersion(arg, process.argv.includes('--plugin-only'))
else if (cmd === 'catalog') addToCatalog()
else if (cmd === 'check') check()
else fail('use: node scripts/release.mjs version <x.y.z> | catalog | check')
