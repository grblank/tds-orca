#!/usr/bin/env node
// Gera orca-plugin/web/vendor/codemirror.js: o CodeMirror 6 num único módulo ES, para o editor cp1252
// (orca-plugin/web/editor/). O frame do ORCA não tem rede nem bundler, então o pacote fica no repositório.
//
//   node scripts/vendor-codemirror.mjs
//
// Instala as versões abaixo (exatas) numa pasta temporária, junta com o esbuild e escreve o arquivo.
// Para atualizar: troque as versões, rode de novo e confira o editor (npm run test:panel).
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const VERSIONS = {
  '@codemirror/state': '6.7.6',
  '@codemirror/view': '6.43.15',
  '@codemirror/commands': '6.11.1',
  '@codemirror/language': '6.13.1',
  '@codemirror/search': '6.7.2',
  '@lezer/highlight': '1.2.5',
  esbuild: '0.28.2'
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'orca-plugin/web/vendor/codemirror.js')
const entry = `
export { EditorState, Compartment, StateEffect, StateField, RangeSetBuilder, Transaction, Annotation, EditorSelection } from '@codemirror/state'
export {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars,
  drawSelection, dropCursor, rectangularSelection, crosshairCursor, Decoration, ViewPlugin, MatchDecorator, WidgetType, showPanel
} from '@codemirror/view'
export { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from '@codemirror/commands'
export {
  StreamLanguage, HighlightStyle, syntaxHighlighting, indentOnInput, bracketMatching, foldGutter, foldKeymap,
  indentUnit, LanguageSupport
} from '@codemirror/language'
export { search, searchKeymap, highlightSelectionMatches, openSearchPanel, gotoLine } from '@codemirror/search'
export { tags } from '@lezer/highlight'
`

const dir = mkdtempSync(join(tmpdir(), 'tds-codemirror-'))
try {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, dependencies: VERSIONS }, null, 2))
  writeFileSync(join(dir, 'entry.js'), entry)
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error'], { cwd: dir, stdio: 'inherit' })
  const esbuild = (await import(join(dir, 'node_modules/esbuild/lib/main.js'))).default
  const r = await esbuild.build({
    entryPoints: [join(dir, 'entry.js')],
    bundle: true,
    format: 'esm',
    minify: true,
    legalComments: 'none',
    target: 'es2022',
    write: false
  })
  const installed = Object.keys(VERSIONS)
    .filter((p) => p !== 'esbuild')
    .map((p) => `${p}@${JSON.parse(readFileSync(join(dir, 'node_modules', p, 'package.json'), 'utf8')).version}`)
  const head =
    `// CodeMirror 6 (MIT, Marijn Haverbeke e colaboradores): ${installed.join(', ')}.\n` +
    '// Gerado por scripts/vendor-codemirror.mjs; não edite à mão. Licenças em web/vendor/LICENSES.md.\n'
  writeFileSync(out, head + r.outputFiles[0].text)
  console.log(`${out}: ${(r.outputFiles[0].contents.length / 1024).toFixed(0)} KB`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
