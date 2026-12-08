# Código de terceiros no painel e no editor

## preact-htm.js

Arquivo `preact/standalone.module.js` do pacote npm `htm@3.1.1`, sem alterações (só o comentário de cabeçalho).
Junta duas bibliotecas:

- **htm** 3.1.1, https://github.com/developit/htm. Copyright 2018 Google Inc. Licenciado sob a Apache License 2.0
  (o mesmo texto de `LICENSE`, na raiz deste repositório).
- **Preact** 10, https://github.com/preactjs/preact. Licença MIT:

  > The MIT License (MIT)
  >
  > Copyright (c) 2015-present Jason Miller
  >
  > Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
  > documentation files (the "Software"), to deal in the Software without restriction, including without limitation
  > the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
  > permit persons to whom the Software is furnished to do so, subject to the following conditions:
  >
  > The above copyright notice and this permission notice shall be included in all copies or substantial portions of
  > the Software.
  >
  > THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
  > THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  > AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
  > TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  > SOFTWARE.

## codemirror.js

CodeMirror 6 num único módulo ES, gerado por `scripts/vendor-codemirror.mjs` (esbuild, minificado) para o editor
TDS (cp1252) em `web/editor/`. Pacotes, todos com licença MIT: `@codemirror/state` 6.7.6, `@codemirror/view` 6.43.15,
`@codemirror/commands` 6.11.1, `@codemirror/language` 6.13.1, `@codemirror/search` 6.7.2, `@lezer/highlight` 1.2.5 e
as dependências deles (`@lezer/common`, `@lezer/lr`, `@marijn/find-cluster-break`, `crelt`, `style-mod`,
`w3c-keyname`). Licença MIT do CodeMirror (os demais pacotes têm o mesmo texto e o mesmo autor, com outros anos):

  > MIT License
  >
  > Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
  >
  > Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
  > documentation files (the "Software"), to deal in the Software without restriction, including without limitation
  > the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
  > permit persons to whom the Software is furnished to do so, subject to the following conditions:
  >
  > The above copyright notice and this permission notice shall be included in all copies or substantial portions of
  > the Software.
  >
  > THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
  > THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  > AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
  > TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  > SOFTWARE.

## Ícones (web/lib/icons.js)

Os traços dos ícones vêm do **Lucide** (https://lucide.dev). Licença ISC:

> ISC License
>
> Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright
> (c) for Lucide are held by Lucide Contributors 2022.
>
> Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby
> granted, provided that the above copyright notice and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL
> IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
> INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN
> AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
> PERFORMANCE OF THIS SOFTWARE.
