# tds-orca (motor)

Motor do [tds-orca](https://github.com/grblank/tds-orca): AdvPL, TLPP e Protheus para o ORCA IDE e para agentes de IA.
Traz o daemon que fala com o AppServer pelo advpls da TOTVS, a CLI `tdso` e o servidor MCP `tds`.

> Projeto comunitário e **não oficial**: não é feito nem mantido pela TOTVS. Deriva do TDS-VSCode (Apache-2.0).

```bash
npm i -g tds-orca
tdso doctor
```

Requer Node.js 20 ou mais novo. No ORCA, instale também o plugin (`orca plugin catalog add grblank/tds-orca` e
`orca plugin install grblank.tds`). Fora do ORCA, a CLI e o MCP funcionam sozinhos.

## CLI

```bash
tdso servers                     # servidores (os do TDS-VSCode aparecem sozinhos) e o tipo de cada ambiente
tdso connect <servidor> [amb]    # login salvo; sem ele, pede a senha uma vez
tdso compile src/MATA010.prw     # diagnósticos arquivo:linha:coluna
tdso patch apply pacote.ptm --yes
tdso rpo functions --filter U_
tdso monitor users
tdso --help
```

`--json` dá saída para máquinas. Códigos de saída: `0` ok, `1` erro, `2` compilação com erros, `3` negado pela
política, `4` sem conexão, `5` precisa de senha.

## Agentes de IA (MCP)

```bash
claude mcp add tds -- tdso mcp
```

Ou, em qualquer cliente MCP: `{"mcpServers": {"tds": {"command": "tdso", "args": ["mcp"]}}}`.

O agente usa a sessão que uma pessoa abriu (`tdso connect` ou o painel do ORCA) e nunca vê senha nem token.
Produção e ambientes sem tipo são somente leitura para agentes; homologação e desenvolvimento compilam. Fontes são
lidos e gravados em cp1252 com `tds_source_read`, `tds_source_edit` e `tds_source_write`.

Ferramentas, níveis e regras: [README do projeto](https://github.com/grblank/tds-orca#para-agentes-de-ia).

## Licença

Apache-2.0. Usa o TOTVS Language Server (`@totvs/tds-ls`, Apache-2.0). TOTVS, Protheus, AdvPL e TLPP são marcas da
TOTVS S.A.
