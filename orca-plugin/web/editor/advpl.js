// Realce de AdvPL/TLPP para o CodeMirror (modo de fluxo, sem gramática completa): o mesmo que a gramática
// TextMate de syntaxes/advpl.tmLanguage.json reconhece, mais as palavras de TLPP. Sem diferença de maiúsculas.
import { StreamLanguage } from '../vendor/codemirror.js'

const words = (s) => new Set(s.split(/\s+/).filter(Boolean))

const KEYWORDS = words(`
  local static private protected public default activate alias begin between case centered class constructor data
  define dialog do else elseif end endcase endclass enddo endfunction endif exit for from function get if loop main
  method next of otherwise pixel return select step to user var while where as each in
  try catch finally endtry throw namespace using interface endinterface implements inherit from self super new
  wsservice wsmethod wsdata wsstruct endwsservice wsrestful endwsrestful wsclient endwsclient wssend
  beginsql endsql transaction sequence recover break with procedure template webuser project
`)
const TYPES = words(`character numeric logical date array object codeblock variant json integer decimal double long
  char`)
const BUILTINS = words(`
  alltrim allltrim len substr upper lower str val dtos stod ctod dtoc date time padr padl padc space replicate
  strtran at rat iif empty valtype aadd ascan asort adel asize aclone aeval acopy ains afill atail eval
  dbselectarea dbsetorder dbseek dbskip dbgotop dbgobottom dbgoto eof bof found reclock msunlock reccount recno
  dbcloseArea dbclosearea dbusearea select alias fieldpos fieldget fieldput xfilial xfil getmv supergetmv putmv
  msgalert msginfo msgstop msgyesno conout fwlogmsg help userexception errorblock break
  rpcsetenv rpcsettype rpcclearenv prepare environment tcquery tcgenqry mpsysopenquery changequery retsqlname
  getnextalias getarea restarea fwrestarea fwgetarea transform round int noround abs max min mod
  fwmbrowse fwformview fwformmodel fwformstruct fwloadmodel fwloadview fwexecview menudef modeldef viewdef
  fwfilial fwcodfil fwxfilial cfilant cempant cusername nmodulo
`)

const parser = {
  name: 'advpl',
  startState: () => ({ inComment: false }),
  token(stream, state) {
    if (state.inComment) {
      if (stream.skipTo('*/')) {
        stream.match('*/')
        state.inComment = false
      } else stream.skipToEnd()
      return 'comment'
    }
    if (stream.eatSpace()) return null
    if (stream.match('//')) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.match('/*')) {
      state.inComment = true
      return 'comment'
    }
    // Linha que começa com * (comentário do Clipper) ou && (comentário de fim de linha).
    if (stream.sol() && stream.match(/^\*/)) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.match('&&')) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.sol() && stream.match(/^#\s*\w+/)) return 'meta'
    const ch = stream.peek()
    if (ch === '"' || ch === "'") {
      stream.next()
      while (!stream.eol()) if (stream.next() === ch) break
      return 'string'
    }
    if (stream.match(/^\.(t|f|and|or|not)\./i)) return 'atom'
    if (stream.match(/^0x[0-9a-f]+/i) || stream.match(/^\d+(\.\d+)?/)) return 'number'
    if (stream.match(/^:=|^\+=|^-=|^\*=|^\/=|^==|^!=|^<>|^<=|^>=|^\+\+|^--|^[-+*/%<>=!$^&@|]/)) return 'operator'
    if (stream.match(/^[A-Za-z_][\w]*/)) {
      const w = stream.current().toLowerCase()
      if (w === 'nil' || w === 'true' || w === 'false' || w === 'null') return 'atom'
      if (KEYWORDS.has(w)) return 'keyword'
      if (TYPES.has(w)) return 'typeName'
      if (stream.match(/^\s*\(/, false)) return BUILTINS.has(w) ? 'variableName.standard' : 'variableName.function'
      return 'variableName'
    }
    if (stream.match(/^[{}()[\],;:]/)) return 'punctuation'
    stream.next()
    return null
  },
  languageData: {
    commentTokens: { line: '//', block: { open: '/*', close: '*/' } },
    closeBrackets: { brackets: ['(', '[', '{', '"', "'"] }
  }
}

export const advpl = StreamLanguage.define(parser)
