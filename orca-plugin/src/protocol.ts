// Contrato painel ↔ worker. O worker (src/worker.ts) o importa; o painel (web/) é JavaScript e segue os mesmos nomes.
export {}

type Json = string | number | boolean | null | Json[] | { [k: string]: Json }

declare module 'orca' {
  /** Resposta de uma operação do daemon: o código de erro (needs_password, denied...) chega ao painel. */
  type TdsReply = { ok: true; result: Json } | { ok: false; code: string; message: string; data?: Json }
  type FsMode = 'folders' | 'patches' | 'ini' | 'sources'
  type FsEntry = { name: string; path: string; kind: 'dir' | 'file'; size?: number; mtime?: number }
  type FsPlace = { label: string; path: string; icon: 'folder' | 'download' | 'code' | 'star' }
  type PickPurpose = 'patches' | 'includes' | 'ini' | 'output'
  type EditorInfo = { path: string | null; name: string | null; rel: string | null; connected: boolean; monitorOnly: boolean }
  type EditorTextKey = { n: number; k: number; base: number; lines: number; h: string }

  interface PluginRequests {
    /** Repassa uma operação ao daemon tds-orca como pessoa (caller "human"). */
    'tds.call': { input: { method: string; params?: { [k: string]: Json } }; output: TdsReply }
    /** Como tds.call, mas responde na hora e entrega o resultado por `tds.result` (defrag, pacotes). */
    'tds.start': { input: { jobId: string; method: string; params?: { [k: string]: Json } }; output: { started: true } }
    /** Compila pelo worker e responde na hora; o resultado chega por `tds.compiled` (e vai para a barra de status). */
    'tds.compile': { input: { files: string[]; syntaxOnly?: boolean }; output: { started: true } }
    /** Fontes alterados no git do workspace em foco. */
    'tds.changed': { output: { files: string[]; cwd: string | null } }
    /** Abre um arquivo do workspace no editor do ORCA. */
    'tds.open': { input: { file: string }; output: { ok: boolean; message?: string } }
    /**
     * Lista uma pasta (o explorer da aba Fontes usa o modo `sources`). Sem `path`, abre na pasta mais útil.
     * Um `path` de arquivo lista a pasta dele e devolve o arquivo em `select`.
     */
    'tds.fs.list': {
      input: { mode: FsMode; path?: string }
      output:
        | { ok: true; path: string; parent: string | null; entries: FsEntry[]; truncated: boolean; includes: number; select?: string; places: FsPlace[] }
        | { ok: false; message: string; places: FsPlace[] }
    }
    /** Busca fontes pelo nome no workspace em foco. */
    'tds.fs.search': { input: { query: string; limit?: number }; output: { files: FsEntry[]; truncated: boolean } }
    /** Tamanho e data de arquivos (lista de pacotes escolhidos). */
    'tds.fs.stat': { input: { paths: string[] }; output: { path: string; exists: boolean; size?: number; mtime?: number }[] }
    /**
     * Diálogo nativo de abrir arquivo/pasta do sistema. Responde na hora; a escolha chega por `tds.picked`
     * (a pessoa pode demorar mais que os 2 min de uma requisição). `purpose` lembra a última pasta de cada uso.
     */
    'tds.pick': {
      input: { id: string; kind: 'file' | 'folder'; multiple?: boolean; title: string; purpose: PickPurpose }
      output: { started: true }
    }
    /**
     * Editor TDS (cp1252). O ORCA não diz a um editor de plugin qual arquivo ele abriu e entrega só o texto lido como
     * UTF-8 (acento cp1252 vira U+FFFD). O editor manda a chave desse texto (`textKey` de web/editor/cp1252.js) e o
     * worker acha o arquivo nos workspaces: um (`path`), vários iguais (`matches`, a pessoa escolhe) ou nenhum.
     * `mirror`: o texto era o espelho de alterações não salvas deste editor (ele foi reaberto).
     */
    'tds.editor.open': {
      input: { key: EditorTextKey }
      output: EditorInfo & { mirror: boolean; matches: { path: string; name: string; rel: string }[] }
    }
    /** A pessoa escolheu qual dos arquivos iguais (`matches`) está aberto. */
    'tds.editor.use': { input: { path: string }; output: EditorInfo & { message?: string } }
    /** Bytes do arquivo deste editor, em pedaços de 40 KB (base64); `fp`: impressão digital do arquivo inteiro. */
    'tds.editor.read': {
      input: { offset: number }
      output: { ok: true; size: number; fp: string; data: string; done: boolean } | { ok: false; message: string }
    }
    /** Impressão digital do arquivo no disco agora (para saber se mudou fora). */
    'tds.editor.stat': { input: Record<string, never>; output: { fp: string | null } }
    /** O editor pôs no documento do ORCA o espelho de alterações não salvas: chave dele, para reabrir. */
    'tds.editor.mirror': { input: { key: EditorTextKey }; output: { ok: true } }
    /**
     * Grava os bytes cp1252, em pedaços (`offset`, `data` em base64, `last` no último). Só grava se o disco ainda
     * for `base` (o que o editor leu), a não ser com `force`. Depois faz o que salvar faz no TDS (compilar ao salvar).
     */
    'tds.editor.write': {
      input: { offset: number; data: string; size: number; base: string | null; last: boolean; force?: boolean }
      output: { ok: true; fp?: string; compiling?: boolean } | { ok: false; conflict: boolean; message: string }
    }
    /** Compila o arquivo deste editor; o resultado chega por `tds.editor.compiled`. */
    'tds.editor.compile': { input: Record<string, never>; output: { ok: boolean; message?: string } }
    /** O editor ganhou o foco: o arquivo dele vira o fonte atual (o que o Ctrl+F9 do ORCA compila). */
    'tds.editor.focus': { input: Record<string, never>; output: { ok: true } }
    /** Estado que o painel precisa ao abrir. */
    'tds.bootstrap': {
      output: {
        engineOk: boolean
        engineError?: string
        status: Json
        inventory: Json
        activity: Json
        current: string | null
        compileOnSave: boolean
        cwd: string | null
      }
    }
  }
  interface PluginPanelEvents {
    /** Evento do daemon (session, inventory, activity, busy). */
    'tds.event': { type: string; [k: string]: Json }
    /** Resultado de um `tds.start`. */
    'tds.result': { jobId: string; reply: TdsReply }
    /** Compilação terminada (F9, Ctrl+F10, salvar ou painel). */
    'tds.compiled': { files: string[]; label: string; result?: Json; error?: string; at: number }
    /** Mudou o "fonte atual" (o último AdvPL/TLPP salvo): é o que o F9 compila. */
    'tds.current': { file: string | null }
    'tds.engine': { ok: boolean; error?: string }
    /** Só para editores TDS: compilação do arquivo deles começou / terminou (resultado inteiro, com diagnósticos). */
    'tds.editor.compiling': Record<string, never>
    'tds.editor.compiled': { result?: Json; error?: string }
    /** Só para editores TDS: a conexão mudou. */
    'tds.editor.session': { connected: boolean; monitorOnly: boolean }
    /** Resultado de um `tds.pick`: caminhos, cancelado, sem diálogo no sistema (`unavailable`) ou erro. */
    'tds.picked': { id: string; paths?: string[]; cancelled?: boolean; unavailable?: boolean; message?: string }
  }
}
