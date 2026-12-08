# Arquitetura do tds-orca

## O ponto de partida

O TDS-VSCode é uma extensão do VS Code, mas quase tudo que importa nele não está no código TypeScript:
está no **advpls** (`@totvs/tds-ls`), um binário da TOTVS que roda como servidor de linguagem (LSP). Conectar
num AppServer, compilar, aplicar pacote, inspecionar o RPO e desfragmentar são requisições JSON-RPC
`$totvsserver/*` que a extensão manda para esse binário. A extensão é, na maior parte, interface em volta disso.

O ORCA não é um fork do VS Code. Ele tem um sistema de plugins próprio (`orca-plugin.json`), com:

| O ORCA oferece | O ORCA **não** oferece (versão 1.4.299) |
| --- | --- |
| Gramáticas TextMate (`syntaxes`) | Cliente LSP no editor (autocompletar, ir para definição, hover, erros sublinhados) |
| Painéis (`panels`) com componentes ou HTML | Interface de depuração (DAP) |
| Worker Node com acesso à máquina (`trusted-worker`) | API de "arquivo ativo no editor" para comandos |
| Comandos, atalhos, barra de status, configurações, secrets | Snippets |
| Hooks: antes de salvar, antes de lançar agente, antes de um agente usar uma ferramenta | |
| **`mcpServers`**: servidores MCP que o ORCA entrega a todo agente que lança | |

Testado nesta máquina: o advpls sobe fora do VS Code e responde ao `initialize` e às requisições TOTVS por stdio
(`initialize` em ~170 ms). Então o TDS pode ser reconstruído no ORCA sem depender de nada do VS Code.

## Desenho

```
          pessoa                              agentes de IA (Claude, Codex, Gemini...)
            │                                   │                    │
   ┌────────┴─────────┐                  ┌──────┴──────┐      ┌──────┴──────┐
   │ Plugin ORCA      │                  │ MCP          │      │ terminal    │
   │ painel, status,  │                  │ `tdso mcp`   │      │ `tdso ...`  │
   │ hooks, comandos  │                  │ (mcpServers) │      │             │
   └────────┬─────────┘                  └──────┬──────┘      └──────┬──────┘
            │ caller=human                      │ caller=agent       │ caller=agent (TDSO_CALLER)
            └──────────────┬────────────────────┴────────────────────┘
                           │  NDJSON em socket Unix (~/.tds-orca/daemon.sock, 0600)
                  ┌────────┴────────┐
                  │ daemon tds-orca │  uma sessão, política por ambiente, log de atividade
                  └────────┬────────┘
                           │  JSON-RPC por stdio ($totvsserver/*)
                    ┌──────┴──────┐
                    │   advpls    │  (@totvs/tds-ls, Apache-2.0)
                    └──────┬──────┘
                           │
                     AppServer Protheus
```

### Por que um daemon

- **Uma sessão só.** A pessoa conecta no painel; o agente compila no mesmo servidor e ambiente, sem nunca ver a senha.
- **Um advpls só.** Evita reconectar e reautenticar a cada comando de terminal.
- **Um lugar para a política e o log.** Toda operação, de qualquer origem, passa pelo mesmo `Engine.call()`,
  que confere a permissão e registra quem fez o quê.

### Por que o motor é um pacote npm separado do plugin

- O advpls tem 16 MB (Linux), 29 MB (macOS) e 37 MB (Windows). Os três somados passam do limite de 50 MiB por plugin.
- O motor serve também fora do ORCA: CI, outros editores e qualquer agente que fale MCP.

## Peças

| Pasta | O que é |
| --- | --- |
| `engine/src/advpls.ts` | Processo advpls + JSON-RPC. Captura `window/logMessage` e `textDocument/publishDiagnostics`. |
| `engine/src/protocol.ts` | Contrato das requisições TOTVS, portado de `tds-vscode/src/protocolMessages.ts`. Funções puras: testáveis sem servidor. |
| `engine/src/servers.ts` | Inventário: junta o `tds-orca.yaml` do projeto, o cadastro do tds-orca (`~/.tds-orca/servers.json`) e o do TDS-VSCode (`~/.totvsls/servers.json`, **nunca escrito**). Tipo de cada ambiente, ligações entre cadastros do mesmo AppServer, avisos, logins salvos (`~/.tds-orca/sessions.json`) e política de agentes. Ver [CONFIGURACAO.md](CONFIGURACAO.md). |
| `engine/src/appserver-ini.ts` | Lê ambientes e porta de um `appserver.ini`. |
| `engine/src/engine.ts` | Tabela de operações, política, fila de operações exclusivas, log de atividade. |
| `engine/src/daemon.ts`, `client.ts` | Daemon e cliente. O daemon sobe sozinho no primeiro uso e encerra após 30 min sem clientes e sem sessão. |
| `engine/src/cli.ts` | `tdso`. Saída para pessoas ou `--json`; códigos de saída estáveis. |
| `engine/src/mcp.ts` | Servidor MCP (stdio) com as ferramentas `tds_*`. |
| `engine/src/sources.ts` | Ler, editar e gravar fontes em cp1252 para agentes (`tds_source_read/edit/write`): preserva os bytes e o fim de linha e recusa caracteres que o cp1252 não tem. |
| `orca-plugin/src/` | Worker do plugin: fala com o daemon, hooks (compilar ao salvar, guardas de agentes), comandos, barra de status, diálogo nativo de arquivos (`dialogs.ts`) e listagem do workspace (`files.ts`). |
| `orca-plugin/web/` | Painel HTML (Preact + htm em `web/vendor/`, sem build): `app.js`, `lib/` (ponte com o worker, estado, componentes) e `views/` (uma por aba). Conversa com o worker por `orca.plugin.request`/`on`, nomes em `src/protocol.ts`. |
| `orca-plugin/web/editor/` | Editor TDS (cp1252), um `customEditors` de texto: `cp1252.js` (codec e a chave do texto que acha o arquivo, sem dependências; os testes do worker importam o mesmo arquivo), `session.js` (a única parte que fala com `orca.document` e com o worker sobre o arquivo), `advpl.js` (realce) e `main.js` (CodeMirror 6, de `web/vendor/codemirror.js`, gerado por `scripts/vendor-codemirror.mjs`). |

## Só monitorar

Um servidor marcado **só monitorar** (`servers.setMonitorOnly`, `tdso server monitor-only`, painel) recusa, para
**todos**, pessoas inclusive, as operações que alteram o servidor (`changesServer` em `Engine.ops`): compilar,
aplicar pacote, apagar do RPO, revalidar e desfragmentar. O pedido nem chega ao advpls. Monitor, informações,
inspetor, validar pacote e gerar pacote seguem. É para a produção que se acompanha pelo tds-orca mas nunca se
compila dali. Marcar é `config` (agentes podem); desmarcar é só de pessoa. Dois cadastros ligados (mesmo AppServer):
se um é só monitorar, os dois são. No `tds-orca.yaml`, `monitorOnly: true` vale na hora e fica guardado: tirar a
linha do arquivo não desmarca (o arquivo só aperta sozinho); quem desmarca é uma pessoa, no painel.

## Política para agentes

Cada ambiente tem um nível de acesso **para agentes** (pessoas não passam por ele):

| Nível | Permite |
| --- | --- |
| `none` | nada |
| `read` | status, inspetor de objetos e funções, informações do RPO, conteúdo e validação de pacote, monitor (listar e ver se está bloqueado), informações do servidor |
| `compile` | o anterior + compilar + gerar pacote |
| `admin` | o anterior + aplicar pacote, desfragmentar, revalidar, apagar do RPO, mensagem, desconectar e derrubar usuários, bloquear novas conexões |

O nível padrão vem do **tipo do ambiente**: produção e *sem tipo* ficam em `read`; homologação e desenvolvimento,
em `compile`. Um ambiente que ninguém classificou é tratado como produção: proteger é o padrão, liberar é escolha.
O nome do ambiente só gera uma **sugestão** de tipo, que a pessoa aceita com um clique. A aba Agentes (ou
`tdso policy set`) ajusta o nível de um ambiente acima ou abaixo do padrão.

Quando o tipo vem de mais de um lugar (arquivo do projeto, escolha local, outro cadastro do mesmo AppServer),
vale o mais restrito. O `tds-orca.yaml` do repositório aperta na hora, mas só afrouxa depois que uma pessoa aceita:
agentes editam arquivos do repositório e não podem se dar acesso assim.

Quem pode cada operação (`need` em `Engine.ops`):

| `need` | Pessoas | Agentes |
| --- | --- | --- |
| `none`, `read`, `compile`, `admin` | sempre | conforme o nível do ambiente conectado |
| `config` | sempre | sim: cadastro que nunca aumenta o que agentes fazem (servidor e ambiente novos, includes, ligar cadastros, marcar produção, gravar o `tds-orca.yaml`) |
| `human` | sempre | nunca: conectar, afrouxar tipo, aceitar o `tds-orca.yaml`, política, remover e ignorar avisos, parar o AppServer |

Como o daemon sabe que é um agente:

1. Pelo MCP, sempre.
2. No terminal, pela variável `TDSO_CALLER=agent`, que o plugin injeta em **todo** agente lançado pelo ORCA
   (hook `agent.launch.before`). Fora do ORCA, há uma heurística (`CLAUDECODE`, `CODEX_*`, `GEMINI_CLI`...).
   Não existe `TDSO_CALLER=human`: com marca de agente no ambiente, o `tdso` age como agente.
3. O hook `agent.tool.before` recusa comandos em que um agente tenta mudar `TDSO_CALLER`/`TDSO_HOME`, qualquer
   ferramenta que toque `~/.totvsls` ou `~/.tds-orca` (logins salvos), e avisa antes de rodar um
   `tdso patch apply`/`rpo defrag` sem acesso `admin`.

Isso protege contra engano, não contra um processo malicioso da mesma conta: um programa rodando como você pode
falar com o socket do daemon dizendo que é uma pessoa. O daemon só aceita conexões da própria conta (socket 0600).

Toda recusa entra no log de atividade e gera notificação no ORCA.

## Paridade com o TDS-VSCode

✅ feito nesta fase · 🟡 parcial · ⬜ próximas fases · ➖ depende de algo que o ORCA não tem

| TDS-VSCode | tds-orca | Observação |
| --- | --- | --- |
| Destaque de sintaxe AdvPL/TLPP/4GL | ✅ | gramáticas do TDS |
| Árvore de servidores com grupos e ambientes | ✅ | aba Servidores; os do TDS-VSCode aparecem sozinhos |
| Cadastrar servidor (mesmo formulário), validar build | ✅ | testa o AppServer ao salvar; sugere includes |
| Renomear, mudar grupo e includes, excluir | ✅ | os do TDS-VSCode são ajustados só no tds-orca |
| Conectar, desconectar, selecionar ambiente | ✅ | duplo clique no ambiente, `tdso connect` |
| Reconectar sem senha (token salvo) | ✅ | usa também o login salvo do TDS-VSCode; guarda o token, nunca a senha |
| Ambientes a partir do `appserver.ini` | ✅ | novo; o TDS pede um por um |
| Compilar / recompilar arquivo ou pasta | ✅ | `Ctrl+F9` (fonte atual = último salvo), botão direito no explorer da aba Fontes, `tdso compile`, `tds_compile` |
| Compilar só sintaxe | ✅ | |
| Compilar ao salvar | ✅ | no editor TDS (cp1252), o worker grava o arquivo e compila em seguida; na visão Source, hook `editor.save.before` |
| Encoding cp1252 dos fontes | ✅ | editor TDS (cp1252) é o padrão para `.prw`, `.tlpp`, `.ch`...; a visão Source não grava acento em UTF-8 (hook); agentes editam por `tds_source_*` |
| Tabela de resultados da compilação | ✅ | aba Fontes › Última compilação; clique abre o arquivo |
| Compilar editores abertos / workspace | ✅ | `Ctrl+F10` compila os alterados no git (o ORCA não expõe os editores abertos); workspace inteiro pelo explorer |
| Aplicar pacote, validar, ver conteúdo | ✅ | janela de arquivos do sistema (o worker abre zenity/kdialog, Finder ou Explorer); vários de uma vez, na ordem da lista |
| Gerar pacote a partir do RPO | ✅ | inspetor da aba RPO: marcar os fontes › Gerar pacote… (pasta escolhida na janela do sistema) |
| Gerar pacote por diferença / de pasta | ⬜ | |
| Inspetor de objetos e de funções | ✅ | com filtro e limite (agente não puxa o RPO inteiro) |
| Desfragmentar, revalidar, verificar integridade do RPO | ✅ | |
| Excluir arquivo/recurso do RPO | ✅ | botão direito no explorer da aba Fontes (arquivo ou pasta) ou pelo inspetor; em produção pede o nome do ambiente |
| Informações do RPO | ✅ | |
| Token de RPO / chave de compilação | 🟡 | `--rpo-token-file` no connect; falta tela e chave legada (`compileKey`) |
| Monitor (usuários, derrubar conexão, mensagem, bloquear servidor) | ✅ | aba Monitor: desconectar (`appKillUser`) ou derrubar na hora (`killUser`), mensagem, bloquear novas conexões. Como o TDS, abre uma segunda conexão do tipo monitor (`reconnect` com connType 13, nome `<servidor>_monitor`); com o token da sessão de compilação o AppServer devolve a lista vazia e "bloqueado" |
| Parar o AppServer | ✅ | aba Monitor; só pessoas (`need: human`), digitando o nome do servidor |
| Templates (`templateApply`) | ⬜ | |
| Gerar cliente de WebService | ⬜ | |
| Login OIDC (TOTVS Identity) | ⬜ | |
| Formatação | ⬜ | o TDS formata em TypeScript; dá para portar e ligar no `editor.save.before` |
| Snippets | ➖ | o ORCA não tem contribuição de snippets |
| Autocompletar, hover, definição, referências, renomear | ➖ / ⬜ | sem LSP no editor do ORCA; **para agentes** dá para expor via MCP (o advpls já responde) |
| Erros sublinhados no editor | ✅ | no editor TDS: linha marcada e a mensagem no fim dela; também no painel e na notificação |
| Depurador (DAP), TDS Replay | ➖ / ⬜ | sem UI de debug no ORCA; um painel próprio falando DAP com `@totvs/tds-da` é possível, mas é a maior peça |
| Servidor MCP | ✅ | o TDS tem um (HTTP, dentro do VS Code); aqui ele chega sozinho a todo agente do ORCA |

## O que é melhor que o TDS, pensando em agentes

1. **Zero configuração para o agente.** O ORCA entrega o MCP `tds` a todo agente que lança. Não há porta, URL nem
   arquivo de configuração para colar.
2. **O agente usa a sessão da pessoa, sem senha.** Conectar é sempre humano.
3. **Produção protegida por padrão**: ambiente sem tipo é produção para agentes. A pessoa classifica com um
   clique (o nome já sugere) e ajusta a política por ambiente.
4. **Configuração da equipe no repositório.** `tds-orca.yaml` sem segredos: quem clona já tem servidores, tipos e
   includes. Avisos de cadastro duplicado e include faltando aparecem antes do erro de compilação.
5. **Log compartilhado.** A aba Agentes mostra, ao vivo, o que cada agente compilou, aplicou ou tentou e foi barrado.
6. **Mesma coisa no terminal.** `tdso ... --json` com códigos de saída estáveis serve para agente, script e CI.
7. **Resultados pensados para modelo.** Diagnósticos já em `arquivo:linha:coluna`, inspetor com filtro e limite.

## Riscos e o que ainda não foi verificado

- **Sem AppServer nos testes.** Conexão, autenticação, reconexão por token, compilação e pacote seguem o contrato
  exato do TDS-VSCode. Os fluxos (login salvo, senha, senha errada, servidor sem senha, política) são testados com um
  simulador do advpls (`engine/src/test/fake-advpls.ts`, via `TDSO_ADVPLS`); com o advpls real, só até "não há
  servidor". O primeiro teste real deve ser num ambiente de homologação.
- **Reconexão com o token do TDS-VSCode.** O TDS-VSCode troca o token a cada reconexão e grava o novo. Se o
  AppServer invalidar o token antigo quando o tds-orca reconecta, o TDS-VSCode pede a senha uma vez. Não verificado.
- **Editor cp1252: como funciona no ORCA 1.4.** Três limites do ORCA moldam o editor TDS (conferidos no código do
  ORCA 1.4.299):
  1. Um editor de plugin `contentKind: "bytes"` só é oferecido para arquivo binário (com byte zero); um `.prw` é texto.
     Por isso o editor é de texto e recebe o arquivo já lido como UTF-8, com U+FFFD no lugar de cada acento cp1252.
  2. O editor não recebe o caminho do arquivo. O worker acha o arquivo nos workspaces pela chave desse texto (`textKey`:
     tamanho, quantos U+FFFD e dois FNV-1a), filtrando por extensão e tamanho. Começa pelo workspace em foco. Dois
     arquivos iguais no mesmo workspace: o editor pergunta qual é. Fora dos workspaces: só leitura.
  3. O ORCA só grava UTF-8: num arquivo que não é UTF-8, ele pergunta "Save as UTF-8?". Quem lê e grava os bytes cp1252
     é o worker (pedaços de 40 KB, porque o canal frame → worker aceita ~65 KB por mensagem).

  O documento do ORCA vira espelho. Com alterações no editor TDS, ele recebe o texto de verdade, e a aba fica "não
  salva" (o ORCA avisa ao fechar). No Ctrl+S, o ORCA pede `editor.flush`. Nele, o documento volta ao que o ORCA leu
  do disco (para o ORCA, nada a gravar) e o worker grava os bytes, conferindo antes se o disco não mudou. Em seguida
  o ORCA relê o arquivo.

  Ctrl+S sem alterações num fonte com acento: o ORCA ainda tenta regravar o texto com `�`. O hook recusa, e o ORCA
  mostra a recusa ("não há alterações para gravar"). Testado com o `mockEditorHost` do ORCA ligado ao worker de
  verdade e no Chrome com um `window.orca` simulado. **Não verificado dentro do ORCA**: o retorno do Ctrl+S quando o
  documento volta ao original durante o `editor.flush`. Se o ORCA não aceitar isso como salvo, a gravação acontece do
  mesmo jeito, mas aparece também a recusa do hook ("já gravou").
- **Visão Source.** Quem trocar para Source vê `�` e, se salvar, o hook recusa a gravação (`guardEncoding`, ligado
  por padrão). O hook só recebe o texto já decodificado, então a proteção é recusar, não converter.
- **Ferramentas de arquivo dos agentes.** O hook `agent.tool.before` recusa `Edit`/`Write`/`apply_patch`/... em fonte
  cp1252 com acento, ou com texto novo acentuado, e indica `tds_source_*`. Os nomes das ferramentas variam por
  agente; um agente que escreva por outro caminho (um script no terminal) não é visto.
- **Limites do ORCA para plugins.** Não há atalho de tecla única (por isso `Ctrl+F9`, não `F9`), nem API do editor
  ativo (o "fonte atual" é o último AdvPL/TLPP salvo ou que teve foco no editor TDS), nem diálogo de abrir arquivo (o worker abre o do sistema:
  `zenity`/`kdialog`, `osascript`, PowerShell; sem eles, o painel pede o caminho), nem menu de contexto no explorer
  do ORCA (`contributes.menus` não existe; o explorer com botão direito fica na aba Fontes). `editor.open` abre o
  arquivo do erro, mas não posiciona na linha. Os atalhos do ORCA não chegam quando o foco está dentro do painel;
  o painel repete `Ctrl+F9`/`Ctrl+F10` por conta própria.
- **`mcpServers` com `command: "tdso"`** depende de o `tdso` estar no PATH do ORCA (o manifesto não aceita caminho
  relativo à pasta do plugin). Em desenvolvimento, `npm run dev:install` resolve sem sudo (`~/.local/bin`).
- **advpls é da TOTVS.** Licença Apache-2.0 (npm), mas o comportamento muda entre versões; fixamos `2.2.8`.

## Próximas fases (sugestão)

1. **Validar no mundo real**: homologação, compilar, aplicar pacote, inspetor. Ajustar o que o servidor responder diferente.
2. **Linguagem para agentes**: ferramentas MCP de definição, referências, hover e símbolos via advpls
   (o TDS já faz isso no MCP dele, em `src/mcp/tools`).
3. **Paridade restante**: token de RPO (tela) e chave de compilação, gerar pacote por diferença, templates, formatador.
4. **Depuração**: painel próprio com DAP sobre `@totvs/tds-da`, e ferramentas MCP de depuração para agentes.
5. **Distribuição**: publicar `tds-orca` no npm e o plugin num catálogo do ORCA.
