# Instruções para agentes neste repositório

- Arquitetura e decisões: `docs/ARQUITETURA.md`. Leia antes de mudar o protocolo ou a política.
- O contrato com o advpls fica em `engine/src/protocol.ts`. A referência é `tds-vscode/src/protocolMessages.ts`;
  ao portar uma operação nova, copie o formato exato dos parâmetros de lá.
- `engine/src/paths.ts` e `orca-plugin/src/daemon-client.ts` calculam o caminho do socket do mesmo jeito.
  Mudou um, mude o outro (o plugin não importa nada de `engine/`).
- Toda operação nova entra em `Engine.ops` com o nível `need` certo (`none`, `read`, `compile`, `admin`, `config`
  ou `human`). `config` só para cadastro que nunca aumenta o que agentes podem fazer. Na dúvida, o mais restritivo.
- Tipo de ambiente: o mais restrito vence; o `tds-orca.yaml` só afrouxa depois de aceito por uma pessoa.
  Ver `docs/CONFIGURACAO.md`.
- Nunca escreva em `~/.totvsls/servers.json`: é do TDS-VSCode da pessoa. Nunca leia nem mostre tokens
  (`savedTokens`, `token`, `~/.tds-orca/sessions.json`): o inventário e o status não os levam, e assim deve ficar.
- Testes: `npm test` (motor), `npm run test:plugin` (worker) e `npm run test:panel` (painel num Chrome headless com o
  `window.orca` de mentira de `orca-plugin/dev/mock-orca.js`). Use `TDSO_HOME` e `TDSO_TDS_SERVERS` apontando para
  pastas temporárias; não use o `~/.tds-orca` real (senão o worker acha o daemon de quem roda).
  Para fluxos de conexão, use o simulador (`TDSO_ADVPLS=engine/dist/test/fake-advpls.js`, configurado por `TDSO_FAKE`).
- Painel (`orca-plugin/web/`, HTML + Preact/htm sem build): toda chamada ao daemon passa por `lib/bridge.js`
  (`tds()`, ou `tdsLong()` para o que pode passar de 2 min). Botões com `onClick` assíncrono mostram o próprio
  andamento (`Button`); resultado de ação vai em `toast` (preso à janela, visível com a tela rolada) ou na própria
  linha/cartão; o que altera o servidor pede `confirmDialog`, com `typeToConfirm` (nome do ambiente) em produção ou
  sem tipo. Arquivo ou pasta da máquina: `choose()` (diálogo nativo pelo worker), nunca um seletor desenhado no
  painel. Cenário novo na tela: acrescente em `dev/mock-orca.js` e em `scripts/panel-smoke.mjs`.
- Operação que altera o servidor (compilar, pacote, RPO) leva `changesServer` em `Engine.ops`: assim ela não roda em
  servidor "só monitorar" (`monitorOnly`), nem para pessoas. Desmarcar `monitorOnly` é coisa de pessoa.
- Editor TDS (cp1252), em `orca-plugin/web/editor/`: `cp1252.js` é o codec (os testes do worker importam o mesmo
  arquivo; `textKey` tem cópia em `src/files.ts`, mude as duas juntas). Só `session.js` fala com `orca.document` e
  com o worker sobre o arquivo (`tds.editor.*`). O ORCA entrega texto UTF-8 e só grava UTF-8: quem lê e grava os
  bytes é o worker (ver "Editor cp1252" em `docs/ARQUITETURA.md`). Cenário novo: `dev/mock-editor.js` e
  `scripts/panel-smoke.mjs` (casos `editor:`).
  `web/vendor/codemirror.js` é gerado por `scripts/vendor-codemirror.mjs`; não edite à mão.
- Fontes AdvPL/TLPP de exemplo ou teste são cp1252 (Windows-1252), nunca UTF-8. Para gravar um, use bytes
  explícitos ou `encode('cp1252')`; com as ferramentas de arquivo de agentes o plugin recusa (use `tds_source_*`).
- Versão e publicação: `npm run release -- version x.y.z` muda plugin, motor e lockfile juntos (`--plugin-only` quando o motor não mudou); o resto está em
  `docs/PUBLICAR.md`. Publicar (tag, push, `npm publish`, tópico no GitHub) é público e usa a conta da pessoa: só
  quando ela pedir. `orca-plugin/LICENSE` e `orca-plugin/NOTICE` são cópias dos da raiz; mude os dois.
  Imagens do manifesto em `orca-plugin/images/`, feitas das prévias com dados fictícios, nunca de telas reais.
  Imagem trocada ganha nome novo e a antiga fica (o catálogo confere o hash das versões já publicadas).
