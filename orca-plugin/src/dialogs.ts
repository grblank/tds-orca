// Diálogo nativo de abrir arquivo ou pasta. O ORCA não oferece um aos plugins, mas o worker roda com o acesso
// da pessoa: chama o do sistema (GNOME/GTK: zenity; KDE: kdialog; macOS: AppleScript; Windows: PowerShell).
import { execFile } from 'node:child_process'

export type PickFilter = { name: string; patterns: string[] }
export type PickOptions = { kind: 'file' | 'folder'; multiple?: boolean; title: string; start?: string; filters?: PickFilter[] }
export type PickResult = { paths: string[] } | { cancelled: true } | { unavailable: true; message: string } | { error: string }
type Candidate = { cmd: string; args: string[]; cancelCodes: number[]; split: (out: string) => string[] }

const lines = (out: string) =>
  out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
const asQuoted = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
const psQuoted = (s: string) => `'${s.replace(/'/g, "''")}'`
const exts = (f: PickFilter[]) => f.flatMap((x) => x.patterns.map((p) => p.replace(/^\*\./, '')))

/** Os comandos a tentar, em ordem, para esta plataforma. Exportado para teste. */
export function pickCommands(o: PickOptions, platform: NodeJS.Platform = process.platform): Candidate[] {
  const filters = o.filters ?? []
  if (platform === 'darwin') {
    const where = o.start ? ` default location (POSIX file ${asQuoted(o.start)})` : ''
    const script =
      o.kind === 'folder'
        ? `POSIX path of (choose folder with prompt ${asQuoted(o.title)}${where})`
        : [
            `set picked to choose file with prompt ${asQuoted(o.title)}${where}` +
              (filters.length ? ` of type {${exts(filters).map(asQuoted).join(', ')}}` : '') +
              (o.multiple ? ' with multiple selections allowed' : ''),
            'if class of picked is list then',
            '  set out to ""',
            '  repeat with f in picked',
            '    set out to out & POSIX path of f & linefeed',
            '  end repeat',
            '  return out',
            'end if',
            'return POSIX path of picked'
          ].join('\n')
    // -128 = a pessoa cancelou (osascript sai com 1 e escreve o código no stderr).
    return [{ cmd: 'osascript', args: ['-e', script], cancelCodes: [1], split: lines }]
  }
  if (platform === 'win32') {
    const filter = [...filters.map((f) => `${f.name}|${f.patterns.join(';')}`), 'Todos os arquivos|*.*'].join('|')
    const script =
      o.kind === 'folder'
        ? [
            'Add-Type -AssemblyName System.Windows.Forms',
            '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
            `$d.Description = ${psQuoted(o.title)}`,
            o.start ? `$d.SelectedPath = ${psQuoted(o.start)}` : '',
            "if ($d.ShowDialog() -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $d.SelectedPath } else { exit 2 }"
          ]
        : [
            'Add-Type -AssemblyName System.Windows.Forms',
            '$d = New-Object System.Windows.Forms.OpenFileDialog',
            `$d.Title = ${psQuoted(o.title)}`,
            `$d.Filter = ${psQuoted(filter)}`,
            `$d.Multiselect = $${o.multiple ? 'true' : 'false'}`,
            o.start ? `$d.InitialDirectory = ${psQuoted(o.start)}` : '',
            "if ($d.ShowDialog() -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $d.FileNames -join \"`n\" } else { exit 2 }"
          ]
    return [{ cmd: 'powershell.exe', args: ['-NoProfile', '-STA', '-Command', script.filter(Boolean).join('; ')], cancelCodes: [2], split: lines }]
  }
  // Linux e afins: zenity (GNOME, Ubuntu) e kdialog (KDE).
  const start = o.start ? (o.start.endsWith('/') ? o.start : `${o.start}/`) : undefined
  const zenity = ['--file-selection', `--title=${o.title}`]
  if (o.kind === 'folder') zenity.push('--directory')
  if (o.multiple) zenity.push('--multiple', '--separator=\n')
  if (start) zenity.push(`--filename=${start}`)
  for (const f of filters) zenity.push(`--file-filter=${f.name} | ${f.patterns.join(' ')}`)
  if (filters.length) zenity.push('--file-filter=Todos os arquivos | *')
  const kfilter = filters.length ? [...filters.map((f) => `${f.patterns.join(' ')}|${f.name}`), '*|Todos os arquivos'].join('\n') : ''
  const kdialog =
    o.kind === 'folder'
      ? ['--title', o.title, '--getexistingdirectory', o.start ?? '.']
      : ['--title', o.title, '--getopenfilename', o.start ?? '.', ...(kfilter ? [kfilter] : []), ...(o.multiple ? ['--multiple', '--separate-output'] : [])]
  return [
    { cmd: 'zenity', args: zenity, cancelCodes: [1], split: lines },
    { cmd: 'kdialog', args: kdialog, cancelCodes: [1], split: lines }
  ]
}

function run(c: Candidate): Promise<PickResult | 'missing'> {
  return new Promise((done) => {
    execFile(c.cmd, c.args, { maxBuffer: 4 << 20, windowsHide: false }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return done('missing')
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0
      if (code === 0) {
        const paths = c.split(stdout)
        return done(paths.length ? { paths } : { cancelled: true })
      }
      if (c.cancelCodes.includes(code) && (c.cmd !== 'osascript' || /-128/.test(stderr) || !stderr.trim())) return done({ cancelled: true })
      done({ error: (stderr || err?.message || `saiu com ${code}`).trim() })
    })
  })
}

export async function pick(o: PickOptions): Promise<PickResult> {
  for (const c of pickCommands(o)) {
    const r = await run(c)
    if (r !== 'missing') return r
  }
  return {
    unavailable: true,
    message:
      process.platform === 'linux'
        ? 'Nenhum diálogo de arquivos encontrado (instale o zenity: sudo apt install zenity). Enquanto isso, cole o caminho.'
        : 'O diálogo de arquivos do sistema não abriu. Cole o caminho.'
  }
}
