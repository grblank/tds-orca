# Servidores e ambientes

## Vindo do TDS-VSCode: não há o que migrar

Abra o painel **TDS Protheus** no ORCA. Os servidores que você cadastrou no TDS-VSCode já estão lá, na mesma árvore:
grupos, servidores, ambientes, pastas de include, o último usuário e o último ambiente de cada um.

O tds-orca **lê** o `~/.totvsls/servers.json` toda vez e **nunca escreve nele**. Os dois convivem: o que você
cadastrar no TDS-VSCode aparece aqui; o que mudar aqui fica só no tds-orca.

O login salvo do TDS-VSCode também vale. Se o TDS-VSCode entra num ambiente sem pedir senha, o tds-orca também
entra (usa o mesmo token de reconexão). Senão, pede a senha uma vez e depois entra sozinho.

Só uma coisa é nova: dizer **o tipo** de cada ambiente.

## Tipo de ambiente

| Tipo | Agentes de IA podem |
| --- | --- |
| Produção | só consultar (RPO, inspetor, validar pacote, monitor) |
| Homologação | consultar e compilar |
| Desenvolvimento | consultar e compilar |
| *sem tipo* | o mesmo que produção |

Pessoas não passam por isso: o tipo só decide o que **agentes** fazem sozinhos (e se compilar ao salvar vale). Para
liberar mais (aplicar pacote, desfragmentar), use a aba **Agentes**.

Na primeira vez, o painel mostra em **Para resolver** quantos ambientes estão sem tipo. **Definir os tipos** abre a
lista já marcada com a sugestão pelo nome (`prod`, `hml`, `teste`, `dev`...): confira e salve. Depois, o tipo de um
ambiente muda clicando nele (detalhes abaixo da árvore) ou com o botão direito › Tipo do ambiente.

## Primeiro uso, passo a passo

1. Abra o painel **TDS Protheus** e confira a árvore (aba Servidores).
2. **Definir os tipos**, confira as sugestões e salve.
3. Se aparecer o aviso *"parecem o mesmo AppServer"* (o mesmo servidor cadastrado pelo IP e pelo nome), clique em
   **É o mesmo**. Os dois passam a ter o mesmo tipo, e vale o mais restrito.
4. Dê dois cliques no ambiente (ou **Conectar**). Se pedir senha, digite uma vez.
5. Opcional: **Compartilhar com a equipe** grava o `tds-orca.yaml` no repositório de fontes aberto.

Pelo terminal é o mesmo:

```bash
tdso servers                         # árvore com tipos e avisos
tdso env accept-suggestions
tdso env tier homolog teste homolog
tdso server link "Prod IP" Producao
tdso connect homolog teste           # login salvo; sem ele, pede a senha
tdso doctor --probe                  # confere includes, avisos e se cada AppServer responde
```

## Servidor novo

**Novo servidor** (aba Servidores) abre os mesmos campos do TDS-VSCode:

- **Tipo, nome, grupo, endereço e porta**. O grupo vira a pasta na árvore, como `ERP` ou `ERP/REST`. **Testar
  conexão** responde ali mesmo com o build do AppServer.
- **Pastas de include**: **Escolher pasta…** abre a janela de pastas do sistema (zenity ou kdialog no Linux, Finder
  no macOS, Explorer no Windows), começando no workspace; dá para marcar várias. Também vêm sugestões (as pastas
  que outros servidores usam e as do repositório com `.ch`). Sem zenity/kdialog, o painel pede para colar o caminho.
- **Ambientes** (opcional): digite o nome e Enter, ou **Ler appserver.ini…** e escolha o arquivo na janela do
  sistema (uma pasta de rede serve). Os ambientes do ini entram na lista e, se a porta estiver vazia, ela vem do ini.

**Cadastrar** testa o AppServer e descobre o build antes de gravar. Num servidor já cadastrado, botão direito ›
**Ler ambientes do appserver.ini…** acrescenta os que faltam. Um ambiente também entra na lista sozinho na primeira conexão.

## Produção só para monitorar

Há produção que se acompanha pelo tds-orca mas nunca se compila nem recebe pacote dali (a atualização segue outro
processo). Marque o servidor como **Só monitorar**: no formulário (Novo servidor ou Editar), no detalhe do servidor
ou com o botão direito › Só monitorar. No terminal: `tdso server monitor-only <servidor> on`.

Com a marca, compilar, aplicar pacote, apagar do RPO, revalidar e desfragmentar ficam bloqueados nesse servidor
**para todos**, você inclusive, não só para agentes. Conectar nele abre direto a aba Monitor; as abas Fontes,
Pacotes e RPO avisam no topo. Monitor, informações do servidor, inspetor e validar pacote funcionam normalmente.

Tirar a marca pede confirmação e só uma pessoa faz (um agente pode marcar, nunca desmarcar). No `tds-orca.yaml`, a
marca é `monitorOnly: true` no servidor e passa para quem clonar o repositório.

## Para a equipe: `tds-orca.yaml`

**Compartilhar com a equipe** (ou `tdso share`) grava na raiz do repositório de fontes:

```yaml
# Servidores Protheus deste repositório (tds-orca). Sem usuários, senhas ou tokens: cada pessoa entra com o seu login.
version: 1
servers:
  - id: k3v9q2m7x1c8w4r6t0y5u2i9o3p7a1
    name: homolog
    group: ERP
    type: protheus
    address: hml.empresa.com.br
    port: 1255
    secure: true
    build: 7.00.240223P
    includes:
      - ./include              # dentro do repositório: caminho relativo
    environments:
      atualizacao: homolog
      teste: development
  - id: b8n2m5q1w7e3r9t4y6u0i2o8p5a3s7
    name: Producao
    address: erp.empresa.com.br
    port: 1243
    environments:
      atualizacao: production
  - id: z4x8c2v6b0n3m7q1w5e9r2t6y0u4i8
    name: Prod IP
    address: 10.0.0.10
    port: 1243
    environments:
      atualizacao: production
    sameAs: b8n2m5q1w7e3r9t4y6u0i2o8p5a3s7
```

Faça commit. Quem clonar o repositório e abrir no ORCA já recebe servidores, ambientes, tipos e includes. Cada
pessoa só digita a própria senha na primeira conexão.

O arquivo não leva usuário, senha nem token, e pode ser editado à mão. Se ele já existir, compartilhar de novo
atualiza a lista de servidores e mantém os comentários.

### Por que alguns tipos do arquivo pedem "Aceitar"

Agentes de IA editam arquivos do repositório. Se o `tds-orca.yaml` bastasse para transformar produção em
desenvolvimento, um agente poderia se dar acesso editando um arquivo. Por isso:

- tipos que **restringem** (marcar como produção, de desenvolvimento para homologação) valem na hora;
- tipos que **liberam** só valem depois que uma pessoa clica **Aceitar** no painel (ou `tdso accept`). Depois de
  aceitos, valem também fora daquele repositório.

Quem clona o repositório vê *"O tds-orca.yaml do projeto define..."* e aceita com um clique.

## Onde fica cada coisa

| Arquivo | Conteúdo | Quem escreve |
| --- | --- | --- |
| `~/.totvsls/servers.json` | cadastro do TDS-VSCode | só o TDS-VSCode |
| `~/.tds-orca/servers.json` (0600) | servidores criados no tds-orca, tipos, ligações, ajustes, política de agentes | tds-orca |
| `~/.tds-orca/sessions.json` (0600) | tokens de reconexão (login salvo), como o `savedTokens` do TDS-VSCode | tds-orca |
| `<repositório>/tds-orca.yaml` | servidores e tipos da equipe | você (pelo painel, `tdso share` ou à mão) |

Precedência: o `tds-orca.yaml` do repositório aberto, depois o cadastro do tds-orca, depois o do TDS-VSCode. Para o
tipo, quando há mais de uma fonte, vale **o mais restrito**.

Senha nunca é guardada; só o token de reconexão que o próprio AppServer devolve, como faz o TDS-VSCode.
**Esquecer login** apaga o do tds-orca (o do TDS-VSCode fica como está).

## Com um agente

Agentes lançados pelo ORCA recebem o MCP `tds` com o prompt **configurar**. Peça *"configure meus servidores
Protheus"*: o agente roda o diagnóstico, cadastra servidores e ambientes (inclusive lendo o `appserver.ini`), liga
cadastros duplicados, marca produção e grava o `tds-orca.yaml`.

O que fica com você: conectar e digitar senha, dizer que um ambiente é homologação ou desenvolvimento, aceitar o
`tds-orca.yaml` e mudar a política de agentes. Agentes não leem `~/.totvsls` nem `~/.tds-orca` (o plugin barra).
