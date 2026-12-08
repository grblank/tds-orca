<p align="center">
  <img src="orca-plugin/images/cover-2.webp" alt="TDS para ORCA: desenvolvimento e administração de ambientes Protheus em AdvPL, TLPP e 4GL" width="100%">
</p>

<h1 align="center">tds-orca</h1>

<p align="center">
  <b>AdvPL, TLPP e Protheus no <a href="https://github.com/stablyai/orca">ORCA IDE</a>, para você e para os seus agentes de IA.</b><br>
  Editor que respeita o cp1252, compilação com <code>Ctrl+F9</code>, pacotes, RPO e monitor, e um servidor MCP com permissão por ambiente.
</p>

<p align="center">
  <img alt="Licença Apache-2.0" src="https://img.shields.io/badge/licen%C3%A7a-Apache--2.0-blue">
  <img alt="ORCA 1.4.276 ou mais novo" src="https://img.shields.io/badge/ORCA-%E2%89%A5%201.4.276-7c3aed">
  <img alt="Node.js 20 ou mais novo" src="https://img.shields.io/badge/node-%E2%89%A5%2020-339933">
  <a href="https://www.npmjs.com/package/tds-orca"><img alt="npm" src="https://img.shields.io/npm/v/tds-orca?label=npm%20tds-orca"></a>
  <img alt="MCP" src="https://img.shields.io/badge/MCP-servidor%20tds-0ea5e9">
</p>

> [!NOTE]
> Projeto comunitário e **não oficial**: não é feito nem mantido pela TOTVS. Deriva do
> [TDS-VSCode](https://github.com/totvs/tds-vscode) (Apache-2.0) e usa o advpls da TOTVS (`@totvs/tds-ls`). Veja [NOTICE](NOTICE).

---

## Em 30 segundos

| Você quer... | No tds-orca |
| --- | --- |
| Abrir um `.prw` sem ver `�` no lugar dos acentos | O editor **TDS (cp1252)** abre os fontes TOTVS por padrão e grava em cp1252, com o fim de linha do arquivo. |
| Compilar | `Ctrl+F9` no fonte, `Ctrl+F10` nos alterados no git. Os erros aparecem na própria linha. |
| Usar os servidores que já tem no TDS-VSCode | Eles aparecem sozinhos, com grupos, includes e logins salvos. Nada a migrar. |
| Aplicar pacote, olhar o RPO, ver quem está conectado | Painel **TDS Protheus**: abas Servidores, Fontes, Pacotes, RPO, Monitor e Agentes. |
| Deixar um agente de IA compilar sem arriscar a produção | Todo agente lançado pelo ORCA recebe o servidor MCP `tds`. Produção é só leitura para agentes, e um servidor marcado **só monitorar** recusa qualquer alteração, inclusive sua. |

## Instalação

**Requisitos:** ORCA 1.4.276 ou mais novo, Node.js 20 ou mais novo, Linux, macOS ou Windows.

**1. Instale o motor** (daemon, CLI `tdso` e servidor MCP; traz o advpls da TOTVS):

```bash
npm i -g tds-orca
tdso doctor          # confere a instalação e lista os servidores que encontrou
```

**2. Instale o plugin no ORCA.** Pelo diretório de plugins do ORCA, procure **TDS**. Ou pelo terminal:

```bash
orca plugin catalog add grblank/tds-orca     # uma vez: o ORCA pede para aprovar o catálogo
orca plugin install grblank.tds              # o plugin roda código: o ORCA mostra o que ele acessa e pede aprovação
```

O ORCA imprime o comando com `--approve <código>`. Rode-o depois de conferir a lista de acessos.

**3. Abra o painel TDS Protheus** na barra lateral direita, dê dois cliques num ambiente e entre com o seu login.

<details>
<summary>Atualizar, remover e instalar sem o catálogo</summary>

```bash
orca plugin update grblank.tds     # o ORCA também atualiza sozinho (a cada 6 h, se "Update plugins automatically" estiver ligado)
npm i -g tds-orca@latest           # o motor se atualiza à parte
orca plugin uninstall grblank.tds
```

Sem o catálogo, a partir de um clone: `orca plugin install ./orca-plugin`. Nesse caso o ORCA não atualiza sozinho.

No Linux, as janelas de arquivo e pasta usam o `zenity` (vem no Ubuntu/GNOME; `sudo apt install zenity` se faltar)
ou o `kdialog` (KDE). Sem nenhum dos dois, o painel pede para colar o caminho.
</details>

## Telas

<table>
  <tr>
    <td width="50%"><img src="orca-plugin/images/shot-editor.webp" alt="Editor TDS (cp1252) com os erros da compilação na linha e o painel na aba Fontes"></td>
    <td width="50%"><img src="orca-plugin/images/shot-admin.webp" alt="Painel TDS Protheus nas abas Servidores, RPO e Monitor"></td>
  </tr>
  <tr>
    <td align="center">Editor cp1252, <code>Ctrl+F9</code> e os erros na linha</td>
    <td align="center">Servidores, RPO e monitor de usuários</td>
  </tr>
  <tr>
    <td colspan="2"><img src="orca-plugin/images/shot-agents-light.webp" alt="Editor em tema claro e a aba Agentes, com o nível de acesso de agentes por ambiente"></td>
  </tr>
  <tr>
    <td colspan="2" align="center">O que agentes de IA podem fazer em cada ambiente</td>
  </tr>
</table>

## O que tem

**Editor TDS (cp1252)** para `.prw`, `.prx`, `.prg`, `.tlpp`, `.ch`, `.th`, `.apw`, `.aph`...
O editor de texto do ORCA lê tudo como UTF-8: num fonte TOTVS os acentos viram `�` e se perdem ao salvar. O editor TDS
abre esses arquivos por padrão (seletor no topo da aba, ao lado de Source), lê os bytes em cp1252 e grava de volta em
cp1252. Tem realce, busca, desfazer, `Ctrl+F9` e os erros da compilação na linha. Caractere que não existe em cp1252
(emoji, seta) fica marcado em vermelho. Arquivo que alguém gravou em UTF-8 é reconhecido e volta para cp1252.
Se alguém salvar pela visão Source, o plugin recusa a gravação que estragaria o arquivo.

**Painel TDS Protheus**

| Aba | O que faz |
| --- | --- |
| **Servidores** | Árvore como a do TDS-VSCode: botão direito, dois cliques para conectar, login com "lembrar". Tipo de cada ambiente (produção, homologação, desenvolvimento) e a opção **só monitorar**. |
| **Fontes** | Fonte atual, alterados no git e o explorer do workspace com botão direito: compilar, só sintaxe, apagar do RPO. Problemas da última compilação. |
| **Pacotes** | Escolha na janela de arquivos do sistema, veja o conteúdo, valide e aplique na ordem. |
| **RPO** | Informações e pacotes aplicados, inspetor de fontes e funções, gerar pacote dos marcados, integridade, revalidar e desfragmentar. |
| **Monitor** | Quem está conectado, mensagem, desconectar, derrubar, bloquear novas conexões e parar o AppServer. |
| **Agentes** | O que agentes podem fazer em cada ambiente e o registro do que fizeram. |

O que altera o servidor pede confirmação. Em produção, você digita o nome do ambiente para confirmar.

**Mais:** compilar ao salvar (só homologação e desenvolvimento), servidor e ambiente na barra de status, destaque de
sintaxe AdvPL, TLPP e 4GL, e o `tds-orca.yaml` no repositório de fontes para a equipe receber servidores, tipos e
includes ao clonar, sem senhas. Veja [docs/CONFIGURACAO.md](docs/CONFIGURACAO.md).

### Para quem vem do TDS-VSCode

| No TDS-VSCode | No tds-orca |
| --- | --- |
| `Ctrl+F9` no arquivo aberto | `Ctrl+F9` no editor TDS compila o arquivo dele. Fora dele, compila o **fonte atual**: o último AdvPL/TLPP que teve foco no editor TDS ou foi salvo (o nome aparece na barra de status). |
| Encoding cp1252 configurado no VS Code | Nada a configurar: os fontes abrem no editor TDS (cp1252). |
| `Ctrl+F10`, editores abertos | `Ctrl+F10` compila os fontes **alterados no git** do workspace. |
| Botão direito na pasta › Compilar / Excluir do RPO | Aba **Fontes**, explorer do workspace: botão direito no fonte ou na pasta. |
| Aplicar pacote › escolher o arquivo | Aba **Pacotes** › **Escolher pacotes…**, na janela de arquivos do sistema; vários de uma vez. |
| New Server › Includes directory | **Escolher pasta…** no formulário. |
| Monitor | Aba **Monitor**. Produção que só se monitora: marque **Só monitorar**. |
| Erros no Problems | Na própria linha do editor TDS e em **Fontes** › Última compilação. |

O ORCA não aceita atalho de uma tecla só, por isso é `Ctrl+F9` (o "recompilar" do TDS) e não `F9`.

## Para agentes de IA

> Esta seção é escrita para você, agente. Quem trabalha **no código deste repositório** segue o [AGENTS.md](AGENTS.md).

### Como você recebe as ferramentas

- **Lançado pelo ORCA** (Claude Code, Codex, OpenCode e outros): o servidor MCP `tds` já vem configurado.
- **Fora do ORCA:** registre `tdso mcp` (stdio). Exemplo para o Claude Code: `claude mcp add tds -- tdso mcp`.
  Em outros clientes: `{"mcpServers": {"tds": {"command": "tdso", "args": ["mcp"]}}}`.
- **Sem MCP:** a CLI `tdso` faz o mesmo. Use `--json` e leia o código de saída.

Você usa a sessão que uma pessoa abriu no painel ou com `tdso connect`. Você não conecta e não recebe senha.

### Regras

1. **Fontes AdvPL/TLPP são cp1252.** Leia e grave com `tds_source_read`, `tds_source_edit` e `tds_source_write`.
   As ferramentas genéricas de arquivo gravam UTF-8; o plugin recusa a edição de um fonte cp1252 por elas.
2. **Depois de editar, compile** com `tds_compile` e corrija os diagnósticos (`arquivo:linha:coluna`) antes de dizer que terminou.
3. **Recusa por política não é erro a contornar.** Explique o que queria fazer e peça à pessoa.
4. **Sem conexão** (`tds_status` diz que não há sessão): peça para a pessoa conectar no painel TDS Protheus.
5. **Nunca leia `~/.totvsls` nem `~/.tds-orca`**: guardam logins. O inventário e o status nunca trazem tokens.

### Fluxo típico

```text
tds_status                      → servidor, ambiente e o que você pode fazer nele
tds_source_read  src/X.prw      → texto decodificado de cp1252
tds_source_edit  src/X.prw      → troca trechos e grava em cp1252
tds_compile      src/X.prw      → diagnósticos; repita até não haver erro
tds_activity                    → o que foi feito (pessoas e agentes)
```

### Ferramentas e o nível que cada uma exige

| Nível | Ferramentas |
| --- | --- |
| livre | `tds_status`, `tds_servers`, `tds_doctor`, `tds_activity`, `tds_source_read`, `tds_source_edit`, `tds_source_write` |
| `read` | `tds_rpo_info`, `tds_rpo_objects`, `tds_rpo_functions`, `tds_rpo_check_integrity`, `tds_patch_info`, `tds_patch_validate`, `tds_monitor_users` |
| `compile` | `tds_compile`, `tds_patch_generate` |
| `admin` | `tds_patch_apply`, `tds_rpo_delete`, `tds_rpo_defrag`, `tds_monitor_message`, `tds_monitor_lock`, `tds_monitor_kill` |
| cadastro | `tds_add_server`, `tds_add_environments`, `tds_link_servers`, `tds_mark_production`, `tds_mark_monitor_only`, `tds_share_project` (só o que não amplia o acesso de agentes) |

| Tipo do ambiente | Nível padrão para agentes |
| --- | --- |
| Produção | `read` |
| Sem tipo | `read` (tratado como produção) |
| Homologação | `compile` |
| Desenvolvimento | `compile` |

Só uma pessoa conecta, define homologação ou desenvolvimento, sobe o nível (`tdso policy set`) e desmarca "só
monitorar". Em servidor **só monitorar**, compilar, aplicar pacote e alterar o RPO são recusados para todos.

### Códigos de saída da CLI

`0` ok · `1` erro · `2` compilação com erros · `3` negado pela política · `4` sem conexão · `5` precisa de senha

## Terminal

```bash
tdso servers                                 # árvore, tipos e avisos
tdso env accept-suggestions                  # tipo pelo nome, para quem não tem
tdso connect Homolog teste                   # login salvo; sem ele, pede a senha uma vez
tdso doctor --probe
tdso share                                   # grava tds-orca.yaml para a equipe
tdso compile src/MATA010.prw
tdso rpo functions --filter U_ --limit 50
tdso patch validate pacote.ptm
tdso patch apply pacote.ptm --yes
tdso server monitor-only Producao on         # só monitorar: bloqueia compilar, pacotes e alterar o RPO
tdso policy set Homolog admin --env teste    # libera agentes neste ambiente
tdso activity
```

`tdso --help` lista tudo.

## Segurança

- O arquivo de servidores do TDS-VSCode (`~/.totvsls/servers.json`) é só lido, nunca gravado.
- Logins salvos ficam com o daemon. Nem o painel, nem o MCP, nem a CLI mostram tokens.
- Produção e ambientes sem tipo são somente leitura para agentes. Um `tds-orca.yaml` vindo do git só afrouxa isso depois
  que uma pessoa aceita.
- Tudo que pessoas e agentes fazem fica no registro de atividade (aba Agentes, `tdso activity`).

Detalhes em [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Desenvolvimento

```text
engine/        pacote npm "tds-orca": advpls + daemon + CLI tdso + servidor MCP
orca-plugin/   plugin do ORCA (orca-plugin.json); o painel é HTML + Preact/htm, sem build
docs/          arquitetura, configuração e publicação
scripts/       smoke test do painel, release, vendor do CodeMirror
```

```bash
npm install
npm run build && npm test        # motor (MCP ponta a ponta com o advpls real; conexão com o simulador)
npm run dev:install              # tdso no PATH a partir do código (desfazer: npm run dev:uninstall)
npm run test:plugin              # worker do plugin
npm run test:panel               # painel e editor num Chrome headless, com dados fictícios
orca plugin dev load ./orca-plugin
```

<details>
<summary>Prévias do painel e do editor fora do ORCA</summary>

```bash
python3 -m http.server -d orca-plugin 8765
# http://127.0.0.1:8765/dev/preview.html?tab=monitor
# http://127.0.0.1:8765/dev/editor-preview.html
```

`dev/preview.html` abre o painel com um `window.orca` de mentira (`dev/mock-orca.js`); parâmetros `tab`,
`theme=light`, `connected=0` (ou `monitor`), `empty=1`, `offline=1` e `do=` (cliques em sequência). O editor tem o
mesmo esquema em `dev/editor-preview.html` com `dev/mock-editor.js`. `node scripts/vendor-codemirror.mjs` regera
`web/vendor/codemirror.js`.
</details>

Publicar uma versão nova: [docs/PUBLICAR.md](docs/PUBLICAR.md).

## Suporte

- **Problema ou ideia:** [abra uma issue](https://github.com/grblank/tds-orca/issues/new/choose). Issues são públicas:
  não cole senha, token, endereço de servidor nem nome de cliente.
- **Falha de segurança:** [relato privado](https://github.com/grblank/tds-orca/security/advisories/new), nunca issue.
- **Pull requests não são aceitos**: são fechados automaticamente. Veja [CONTRIBUTING.md](CONTRIBUTING.md).

## Licença

[Apache-2.0](LICENSE). Créditos de terceiros em [NOTICE](NOTICE). TOTVS, Protheus, AdvPL e TLPP são marcas da TOTVS S.A.
