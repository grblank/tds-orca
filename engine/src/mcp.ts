import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { DaemonClient } from "./client";
import type { CompileOutcome } from "./engine";
import { inventoryLines } from "./format";
import type { Inventory } from "./servers";
import { editSource, readSource, SourceError, writeSource } from "./sources";

const INSTRUCTIONS = `Ferramentas do TDS (TOTVS Developer Studio) para AdvPL/TLPP e Protheus.
- Todas usam a sessão que uma pessoa abriu no painel TDS do ORCA (ou com \`tdso connect\`). Você não conecta nem informa senha: se tds_status disser que não há conexão, peça para a pessoa conectar.
- Fontes AdvPL/TLPP (.prw, .tlpp, .ch...) são cp1252 (Windows-1252). Suas ferramentas de arquivo leem e gravam UTF-8 e estragam os acentos: para ler, editar ou criar esses fontes use tds_source_read, tds_source_edit e tds_source_write.
- Depois de editar um fonte, rode tds_compile nele e corrija os diagnósticos (arquivo:linha:coluna) antes de dizer que terminou.
- Cada ambiente tem um tipo (produção, homologação, desenvolvimento) e um nível de acesso para agentes (none/read/compile/admin). Produção e ambientes sem tipo ficam em "read". Uma recusa por política não é erro a contornar: explique o que queria fazer e peça à pessoa.
- Você pode ajudar a configurar (tds_servers, tds_doctor, tds_add_server, tds_add_environments, tds_link_servers, tds_mark_production, tds_mark_monitor_only, tds_share_project), mas só uma pessoa conecta, define homologação/desenvolvimento e muda a política. Nunca leia ~/.totvsls nem ~/.tds-orca: têm logins salvos.`;

const SETUP_PROMPT = `Ajude a configurar o TDS no ORCA. Passos:
1. Rode tds_doctor e tds_servers. Os servidores do TDS-VSCode já aparecem (só leitura), com grupos, último usuário e login salvo.
2. Para servidores que faltam, pergunte nome, endereço e porta (ou leia o appserver.ini que a pessoa mostrar) e use tds_add_server. O tds-orca testa o AppServer ao cadastrar.
3. Ambientes: se a pessoa tiver o appserver.ini, use tds_add_environments com o caminho dele; senão, pergunte os nomes.
4. Avisos de "mesmo AppServer" (duplicado): confirme com a pessoa e use tds_link_servers.
5. Tipos: você pode marcar produção (tds_mark_production). Para homologação e desenvolvimento, mostre a lista com a sugestão de cada um e peça para a pessoa clicar em "Aceitar sugestões" no painel TDS (ou rodar \`tdso env accept-suggestions\`).
6. Pastas de include: confira em tds_doctor; sem elas a compilação falha.
7. Se a pasta atual é o repositório de fontes da empresa, ofereça tds_share_project para gravar o tds-orca.yaml (sem senhas) e lembre de fazer commit.
8. Por fim, peça para a pessoa conectar no painel TDS (ela digita a senha uma vez; depois entra sozinha).`;

type Json = Record<string, unknown>;

export async function runMcp(): Promise<void> {
  const server = new McpServer({ name: "tds-orca", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  let client: DaemonClient | undefined;

  const daemon = async () => {
    if (!client) {
      const name = server.server.getClientVersion()?.name ?? "mcp";
      client = await DaemonClient.connect({ kind: "agent", name, cwd: process.cwd() });
      client.on("close", () => (client = undefined));
    }
    return client;
  };

  const call = async (method: string, params: Json = {}, format?: (r: any) => string) => {
    try {
      const r = await (await daemon()).request(method, params);
      const text = format ? format(r) : JSON.stringify(r, null, 2);
      return { content: [{ type: "text" as const, text }] };
    } catch (e) {
      const code = (e as { code?: string }).code ?? "failed";
      return { isError: true, content: [{ type: "text" as const, text: `[${code}] ${(e as Error).message}` }] };
    }
  };

  const ro = { readOnlyHint: true, openWorldHint: true };
  const destructive = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

  server.registerTool(
    "tds_status",
    { description: "Servidor Protheus, ambiente e usuário da sessão atual, e o nível de acesso que agentes têm nela.", annotations: ro },
    () => call("status")
  );

  server.registerTool(
    "tds_servers",
    {
      description:
        "Servidores AppServer (do TDS-VSCode, do tds-orca e do tds-orca.yaml do projeto) com ambientes, tipo de cada ambiente, " +
        "acesso de agentes e avisos de configuração. json=true devolve a estrutura completa com ids.",
      inputSchema: { json: z.boolean().optional() },
      annotations: ro,
    },
    (a) => call("inventory", {}, (inv: Inventory) => (a.json ? JSON.stringify(inv, null, 2) : inventoryLines(inv).join("\n")))
  );

  server.registerTool(
    "tds_doctor",
    {
      description:
        "Confere a instalação e o cadastro: advpls, servidores lidos do TDS-VSCode, tds-orca.yaml, pastas de include, avisos. " +
        "probe=true testa se cada AppServer responde (sem login).",
      inputSchema: { probe: z.boolean().optional() },
      annotations: ro,
    },
    (a) =>
      call("doctor", a, (r: { checks: { status: string; title: string; detail?: string; fix?: string }[] }) =>
        r.checks.map((c) => `[${c.status}] ${c.title}${c.detail ? `\n    ${c.detail}` : ""}${c.fix ? `\n    → ${c.fix}` : ""}`).join("\n")
      )
  );

  const config = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  // Fontes em cp1252: rodam aqui mesmo (arquivos da pasta do agente), sem daemon nem servidor.
  const local = (fn: () => string) => {
    try {
      return { content: [{ type: "text" as const, text: fn() }] };
    } catch (e) {
      const code = e instanceof SourceError ? "invalid_params" : "failed";
      return { isError: true, content: [{ type: "text" as const, text: `[${code}] ${(e as Error).message}` }] };
    }
  };
  const fileEdit = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  server.registerTool(
    "tds_source_read",
    {
      description:
        "Lê um fonte AdvPL/TLPP (.prw, .prx, .tlpp, .ch, .th...) decodificando cp1252, com as linhas numeradas. " +
        "Use no lugar da sua ferramenta de leitura: ela mostra os acentos desses arquivos como �.",
      inputSchema: {
        file: z.string().describe("Caminho do fonte (absoluto ou relativo à pasta atual)"),
        offset: z.number().int().positive().optional().describe("Primeira linha (1 = início)"),
        limit: z.number().int().positive().optional().describe("Quantas linhas (padrão 2000)"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (a) => local(() => readSource(a, process.cwd()))
  );

  server.registerTool(
    "tds_source_edit",
    {
      description:
        "Edita um fonte AdvPL/TLPP trocando old_string por new_string (texto exato, como em tds_source_read, sem os números de linha) " +
        "e grava em cp1252, mantendo o fim de linha do arquivo. Recusa caracteres que não existem em cp1252. Depois, compile com tds_compile.",
      inputSchema: {
        file: z.string(),
        old_string: z.string(),
        new_string: z.string(),
        replace_all: z.boolean().optional().describe("Troca todas as ocorrências"),
      },
      annotations: fileEdit,
    },
    (a) => local(() => editSource(a, process.cwd()))
  );

  server.registerTool(
    "tds_source_write",
    {
      description:
        "Cria ou substitui um fonte AdvPL/TLPP inteiro, gravando em cp1252 (CRLF num arquivo novo, como os fontes TOTVS). " +
        "Recusa caracteres que não existem em cp1252. Para mudar um trecho, prefira tds_source_edit.",
      inputSchema: { file: z.string(), content: z.string() },
      annotations: fileEdit,
    },
    (a) => local(() => writeSource(a, process.cwd()))
  );

  server.registerTool(
    "tds_add_server",
    {
      description:
        "Cadastra um AppServer (mesmos campos do TDS-VSCode). Testa o servidor e descobre o build. Os ambientes novos ficam sem tipo " +
        "(tratados como produção) até uma pessoa classificar.",
      inputSchema: {
        name: z.string(),
        address: z.string(),
        port: z.number().int().positive(),
        group: z.string().optional().describe("Pasta/grupo, ex.: ERP ou ERP/REST"),
        type: z.enum(["protheus", "logix", "totvstec"]).optional(),
        includes: z.array(z.string()).optional().describe("Pastas de include (caminhos absolutos)"),
        environments: z.array(z.string()).optional(),
        monitorOnly: z
          .boolean()
          .optional()
          .describe("Só monitorar (produção que não se compila daqui): compilar, aplicar pacote e alterar o RPO ficam bloqueados para todos"),
      },
      annotations: { ...config, openWorldHint: true },
    },
    (a) => call("servers.add", a)
  );

  server.registerTool(
    "tds_add_environments",
    {
      description:
        "Adiciona ambientes a um servidor: pelos nomes ou lendo o appserver.ini (seções com SourcePath). dryRun mostra sem gravar.",
      inputSchema: {
        server: z.string().describe("Nome ou id do servidor"),
        environments: z.array(z.string()).optional(),
        appserverIni: z.string().optional().describe("Caminho do appserver.ini"),
        dryRun: z.boolean().optional(),
      },
      annotations: config,
    },
    (a) =>
      a.appserverIni
        ? call("environment.importIni", { server: a.server, file: a.appserverIni, dryRun: a.dryRun })
        : call("environment.add", { server: a.server, environments: a.environments ?? [] })
  );

  server.registerTool(
    "tds_link_servers",
    {
      description:
        "Marca dois cadastros como o mesmo AppServer (ex.: um pelo IP e outro pelo DNS). Passam a ter o mesmo tipo (o mais restrito) e a mesma política.",
      inputSchema: { server: z.string(), sameAs: z.string() },
      annotations: config,
    },
    (a) => call("servers.link", a)
  );

  server.registerTool(
    "tds_mark_production",
    {
      description:
        "Marca ambientes como produção (agentes só leem). É o único tipo que agentes podem definir; homologação e desenvolvimento são com a pessoa.",
      inputSchema: { items: z.array(z.object({ server: z.string(), environment: z.string() })).min(1) },
      annotations: config,
    },
    (a) => call("environment.setTier", { items: a.items.map((i) => ({ ...i, tier: "production" })) })
  );

  server.registerTool(
    "tds_mark_monitor_only",
    {
      description:
        "Marca um servidor como \"só monitorar\": ninguém compila, aplica pacote nem altera o RPO nele pelo tds-orca (monitor e consultas seguem). " +
        "Agentes podem marcar; desmarcar é com uma pessoa.",
      inputSchema: { server: z.string().describe("Nome ou id do servidor") },
      annotations: config,
    },
    (a) => call("servers.setMonitorOnly", { server: a.server, on: true })
  );

  server.registerTool(
    "tds_share_project",
    {
      description:
        "Grava o tds-orca.yaml na raiz do repositório de fontes atual: servidores, tipos de ambiente e includes relativos, sem usuários, senhas ou tokens. " +
        "Quem clonar o repositório já recebe a configuração. Lembre a pessoa de revisar e fazer commit.",
      inputSchema: { servers: z.array(z.string()).optional().describe("Só estes (nome ou id); padrão: todos") },
      annotations: config,
    },
    (a) => call("project.share", a)
  );

  server.registerPrompt(
    "configurar",
    { title: "Configurar servidores Protheus", description: "Guia o agente para configurar servidores, ambientes e tipos com a pessoa." },
    () => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text: SETUP_PROMPT } }] })
  );

  server.registerTool(
    "tds_compile",
    {
      description:
        "Compila fontes AdvPL/TLPP (arquivos ou pastas) no RPO do ambiente conectado e devolve erros e avisos com arquivo:linha:coluna. " +
        "syntaxOnly=true só verifica a sintaxe, sem gravar no RPO.",
      inputSchema: {
        files: z.array(z.string()).min(1).describe("Caminhos absolutos de fontes ou pastas"),
        syntaxOnly: z.boolean().optional(),
        recompile: z.boolean().optional().describe("Recompila mesmo sem alteração (padrão true)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    (a) =>
      call("compile", a, (r: CompileOutcome) => {
        const lines = r.diagnostics.map((d) => `${d.file}:${d.line}:${d.column}: ${d.severity}: ${d.message}`);
        for (const f of r.files) if (f.status !== "OK" && f.status !== "SUCCESS") lines.push(`${f.status} ${f.file}: ${f.message}`);
        const head = r.ok ? `OK: ${r.files.length} arquivo(s) compilado(s), ${r.warnings} aviso(s).` : `FALHOU: ${r.errors} erro(s), ${r.warnings} aviso(s).`;
        return [head, ...lines].join("\n");
      })
  );

  server.registerTool(
    "tds_patch_info",
    { description: "Lista o conteúdo de um pacote (.ptm/.upd/.pak): programas e datas.", inputSchema: { file: z.string() }, annotations: ro },
    (a) => call("patch.info", a)
  );

  server.registerTool(
    "tds_patch_validate",
    {
      description: "Valida um pacote contra o RPO sem aplicar: mostra o que seria mais antigo que o RPO.",
      inputSchema: { file: z.string() },
      annotations: ro,
    },
    (a) => call("patch.validate", a)
  );

  server.registerTool(
    "tds_patch_apply",
    {
      description:
        "Aplica pacotes no RPO do ambiente conectado. Exige acesso admin para agentes. Valide antes com tds_patch_validate.",
      inputSchema: {
        files: z.array(z.string()).min(1),
        applyOld: z.boolean().optional().describe("Aplica também fontes mais antigos que os do RPO"),
      },
      annotations: destructive,
    },
    (a) => call("patch.apply", a)
  );

  server.registerTool(
    "tds_patch_generate",
    {
      description: "Gera um pacote a partir de programas do RPO.",
      inputSchema: { programs: z.array(z.string()).min(1), dest: z.string(), name: z.string().optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    (a) => call("patch.generate", a)
  );

  server.registerTool(
    "tds_rpo_info",
    { description: "Informações do RPO: data de geração, versão, patches aplicados.", annotations: ro },
    () => call("rpo.info")
  );

  server.registerTool(
    "tds_rpo_objects",
    {
      description: "Inspetor de objetos: fontes e recursos no RPO com data. Use filter para não trazer o RPO inteiro.",
      inputSchema: {
        filter: z.string().optional(),
        limit: z.number().int().positive().max(5000).optional().describe("Padrão 200"),
        includeTres: z.boolean().optional(),
      },
      annotations: ro,
    },
    (a) => call("rpo.objects", { ...a, limit: a.limit ?? 200 })
  );

  server.registerTool(
    "tds_rpo_functions",
    {
      description: "Inspetor de funções: função, fonte e linha no RPO. Útil para achar onde uma User Function está.",
      inputSchema: {
        filter: z.string().optional(),
        limit: z.number().int().positive().max(5000).optional().describe("Padrão 200"),
        onlyPublic: z.boolean().optional(),
      },
      annotations: ro,
    },
    (a) => call("rpo.functions", { ...a, limit: a.limit ?? 200 })
  );

  server.registerTool(
    "tds_rpo_check_integrity",
    { description: "Verifica a integridade do RPO.", annotations: ro },
    () => call("rpo.checkIntegrity")
  );

  server.registerTool(
    "tds_rpo_defrag",
    { description: "Desfragmenta o RPO. Demorado; exige acesso admin para agentes.", annotations: destructive },
    () => call("rpo.defrag")
  );

  server.registerTool(
    "tds_rpo_delete",
    {
      description: "Apaga programas do RPO, pelo nome no RPO ou por arquivos/pastas locais (todos os fontes da pasta). Exige acesso admin para agentes.",
      inputSchema: {
        programs: z.array(z.string()).optional().describe("Nomes no RPO, ex.: MATA010.PRW"),
        files: z.array(z.string()).optional().describe("Arquivos ou pastas locais (caminhos absolutos)"),
      },
      annotations: destructive,
    },
    (a) => call("rpo.delete", a)
  );

  server.registerTool(
    "tds_monitor_users",
    { description: "Usuários e threads conectados ao AppServer (monitor).", annotations: ro },
    () => call("monitor.users")
  );

  const target = z.object({
    username: z.string(),
    computerName: z.string(),
    threadId: z.number(),
    server: z.string(),
    environment: z.string(),
  });

  server.registerTool(
    "tds_monitor_message",
    {
      description: "Envia uma mensagem às conexões do monitor (use os itens de tds_monitor_users). Exige acesso admin para agentes.",
      inputSchema: { users: z.array(target).min(1), message: z.string().min(1) },
    },
    (a) => call("monitor.message", a)
  );

  server.registerTool(
    "tds_monitor_kill",
    {
      description:
        "Desconecta conexões do monitor (itens de tds_monitor_users). now=false pede ao programa para encerrar; now=true derruba na hora. Exige acesso admin para agentes.",
      inputSchema: { users: z.array(target).min(1), now: z.boolean().optional() },
      annotations: destructive,
    },
    (a) => call("monitor.kill", a)
  );

  server.registerTool(
    "tds_monitor_lock",
    {
      description: "Bloqueia (lock=true) ou libera (lock=false) novas conexões no AppServer. Exige acesso admin para agentes.",
      inputSchema: { lock: z.boolean() },
      annotations: destructive,
    },
    (a) => call("monitor.lock", a)
  );

  server.registerTool(
    "tds_activity",
    {
      description: "O que pessoas e agentes fizeram no servidor nesta sessão (compilações, pacotes, RPO).",
      inputSchema: { limit: z.number().int().positive().max(500).optional() },
      annotations: ro,
    },
    (a) => call("activity", a)
  );

  await server.connect(new StdioServerTransport());
}
