# Publicar e manter

O tds-orca sai em duas partes. Sobem juntas quando o motor muda; quando só o plugin muda, só ele ganha versão:

| Parte | Onde | Quem instala faz |
| --- | --- | --- |
| Plugin (`orca-plugin/`) | GitHub, pelo `orca-catalog.json` na raiz do repositório | `orca plugin catalog add grblank/tds-orca` e `orca plugin install grblank.tds`, ou pelo diretório de plugins do ORCA |
| Motor (`engine/`, CLI `tdso`) | npm, pacote `tds-orca` | `npm i -g tds-orca` |

## Por que um catálogo, e não só a tag

O ORCA instala direto de um repositório Git (`orca plugin install dono/repo`) só quando o `orca-plugin.json` está na
**raiz**. Aqui o plugin fica em `orca-plugin/`, ao lado do motor. Para esse caso, o ORCA usa um catálogo: o
`orca-catalog.json` na raiz lista o plugin com `source.path: "orca-plugin"` e cada versão presa a um commit e ao hash do
conteúdo. É o mesmo arranjo de outros repositórios com plugins em subpasta. O diretório de plugins do ORCA
(orca.dev/plugins) encontra o repositório pelo tópico `orca-plugin` no GitHub.

O catálogo só pode listar uma versão que já está num commit. Por isso o arquivo nasce na primeira publicação, pelo
script `scripts/release.mjs`.

## Antes da primeira vez

1. Repositório público no GitHub (o `origin` deste já aponta para ele). O dono do repositório vira o publicador:
   o plugin fica `grblank.tds`.
2. Conta no npm com 2FA: `npm login`. O nome `tds-orca` estava livre quando o projeto foi criado; confira com
   `npm view tds-orca`.
3. `gh auth login`, se for usar o `gh` para o tópico.

## Cada versão

```bash
# 1. versão nova no plugin, no motor e no package-lock (semver: correção 0.1.1, novidade 0.2.0, quebra 1.0.0)
npm run release -- version 0.2.0
#    só o plugin mudou (capa, textos, painel, editor)? o motor fica e o passo 6 não é preciso:
#    npm run release -- version 0.1.1 --plugin-only

# 2. testes e validação
npm test && npm run test:plugin && npm run test:panel
orca plugin validate ./orca-plugin
orca plugin inspect ./orca-plugin      # o que o plugin pede de acesso: mudou? quem atualizar vai precisar aprovar de novo

# 3. commit da versão
git add -A && git commit -m "tds-orca 0.2.0"

# 4. o catálogo ganha a versão do commit acima (roda orca plugin release-entry e valida o catálogo)
npm run release -- catalog
git add orca-catalog.json && git commit -m "catálogo: tds 0.2.0"

# 5. tag e envio
npm run release -- check               # só confere; deve dizer "pronto para publicar"
git tag -a v0.2.0 -m "tds-orca 0.2.0"
git push origin main v0.2.0

# 6. motor no npm (o prepack compila e copia LICENSE e NOTICE)
npm publish -w engine --access public
```

Na primeira publicação, depois do passo 5: `gh repo edit --add-topic orca-plugin` (ou em Settings › About › Topics no
GitHub). Em até uma hora a página `orca.dev/plugins/grblank/tds-orca` mostra o plugin ou o que falta corrigir.

### Como a atualização chega em quem usa

- O ORCA confere os catálogos ao abrir e a cada 6 horas. Com "Update plugins automatically" ligado (o padrão), uma
  versão nova se instala sozinha depois de 12 horas listada. `orca plugin update grblank.tds` adianta.
- Se a versão nova pede acesso que a anterior não pedia (capacidade, comando, atalho, painel), a atualização espera a
  pessoa aprovar, e a versão em uso continua funcionando até lá.
- O motor não se atualiza sozinho: `npm i -g tds-orca@latest`. Diga isso nas notas da versão quando o plugin depender
  de algo novo do motor.

### Regras que o catálogo impõe

- **Versão publicada não muda.** O catálogo da comunidade guarda versão, commit e hash; tag movida é recusada.
  Achou um erro depois de publicar? Publique a próxima versão de correção.
- O `orca-catalog.json` lista a versão mais nova primeiro. O script já faz assim.
- Sem `publisher` no manifesto: o ORCA usa o dono do repositório.

## Imagens

Ficam em `orca-plugin/images/` e são declaradas no manifesto:

| Campo | Arquivo | Regra do ORCA |
| --- | --- | --- |
| `icon` | `icon.png` | quadrado, PNG ou WEBP, de 128×128 para cima, até 256 KB |
| `cover` | `cover.webp` | 16:10 recomendado (1600×1000), de 800×500 para cima, até 1 MB |
| `screenshots` | `shot-*.webp` | até 6, de 1280×800 para cima, até 1,5 MB cada; `theme` mostra só no tema claro ou escuro |

**Imagem nova vai com nome novo** (`cover-3.webp`, `shot-editor-2.webp`) e a antiga fica no repositório: o catálogo
confere o hash das imagens de cada versão já publicada contra os arquivos atuais, e trocar o arquivo no mesmo caminho
invalida as versões antigas (`sha256 does not match`). Depois que nenhuma versão listada usar a imagem antiga, ela pode
sair.

Os screenshots saem das prévias com dados fictícios (`dev/preview.html` e `dev/editor-preview.html`) num Chrome
headless. Nunca use telas com servidores, usuários ou endereços reais.

## Política do diretório do ORCA

O diretório pede: licença detectável, nada de código ofuscado, rastreamento ou binários (executáveis, módulos nativos,
arquivos compactados), e não usar nome, logo ou marca de outra empresa de um jeito que sugira que ela fez ou endossa o
plugin. Por isso o "não oficial" na descrição e no README. Plugin denunciado pode ser removido e desligado nas
instalações.

## Sem catálogo (equipe interna, teste)

- Uma pasta: `orca plugin install ./orca-plugin` num clone. Não atualiza sozinho; o publicador vira `local`.
- Repositório privado: o mesmo catálogo funciona; o ORCA usa as credenciais Git da máquina
  (`gh auth login && gh auth setup-git`).
