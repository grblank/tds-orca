import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { DaemonClient } from "../client";

/** Ponta a ponta: cliente MCP → `tdso mcp` → daemon → advpls real. Sem AppServer. */
test("MCP expõe as ferramentas e respeita sessão e política", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "tdso-mcp-"));
  const tds = join(dir, "servers.json");
  writeFileSync(tds, JSON.stringify({ configurations: [{ id: "h", name: "Homolog", address: "127.0.0.1", port: 1, environments: ["teste"] }] }));
  const env = { ...process.env, TDSO_HOME: join(dir, "home"), TDSO_TDS_SERVERS: tds } as Record<string, string>;
  Object.assign(process.env, { TDSO_HOME: env.TDSO_HOME, TDSO_TDS_SERVERS: tds });

  const transport = new StdioClientTransport({ command: process.execPath, args: [join(__dirname, "..", "cli.js"), "mcp"], env, cwd: dir });
  const client = new Client({ name: "teste-agente", version: "1.0.0" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["tds_status", "tds_compile", "tds_patch_apply", "tds_rpo_objects", "tds_rpo_defrag", "tds_servers", "tds_doctor", "tds_mark_production", "tds_mark_monitor_only", "tds_source_read", "tds_source_edit", "tds_source_write"]) {
      assert.ok(names.includes(n), n);
    }
    const { prompts } = await client.listPrompts();
    assert.ok(prompts.some((p) => p.name === "configurar"));
    const servers = (await client.callTool({ name: "tds_servers", arguments: {} })) as { content: { text: string }[] };
    assert.match(servers.content[0].text, /Homolog/);
    assert.match(servers.content[0].text, /sem tipo/);
    assert.equal(tools.find((t) => t.name === "tds_rpo_defrag")?.annotations?.destructiveHint, true);

    const status = (await client.callTool({ name: "tds_status", arguments: {} })) as { content: { text: string }[] };
    assert.match(status.content[0].text, /totvsls/);

    const compile = (await client.callTool({ name: "tds_compile", arguments: { files: [dir] } })) as { isError?: boolean; content: { text: string }[] };
    assert.equal(compile.isError, true);
    assert.match(compile.content[0].text, /not_connected/);

    // Fontes cp1252: o agente lê com acentos, edita e cria sem estragar a codificação nem o CRLF.
    type Out = { isError?: boolean; content: { text: string }[] };
    const tool = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<Out>;
    writeFileSync(join(dir, "A.prw"), Buffer.from([...Buffer.from("// Inclus"), 0xe3, 0x6f, 0x0d, 0x0a, ...Buffer.from("Return\r\n")]));
    const read = await tool("tds_source_read", { file: "A.prw" });
    assert.match(read.content[0].text, /cp1252, CRLF, 2 linhas/);
    assert.match(read.content[0].text, /1\t\/\/ Inclusão/);
    const edit = await tool("tds_source_edit", { file: "A.prw", old_string: "Return", new_string: 'Return "ação"' });
    assert.equal(edit.isError, undefined, edit.content[0].text);
    assert.ok(readFileSync(join(dir, "A.prw")).equals(Buffer.from([...Buffer.from("// Inclus"), 0xe3, 0x6f, 0x0d, 0x0a, ...Buffer.from('Return "a'), 0xe7, 0xe3, ...Buffer.from('o"\r\n')])));
    const emoji = await tool("tds_source_edit", { file: "A.prw", old_string: "Return", new_string: "Return // 🙂" });
    assert.equal(emoji.isError, true);
    assert.match(emoji.content[0].text, /cp1252/);
    const created = await tool("tds_source_write", { file: "novo/B.tlpp", content: "// função\nReturn\n" });
    assert.equal(created.isError, undefined, created.content[0].text);
    assert.ok(readFileSync(join(dir, "novo", "B.tlpp")).equals(Buffer.from([...Buffer.from("// fun"), 0xe7, 0xe3, ...Buffer.from("o\r\nReturn\r\n")])));
    assert.equal((await tool("tds_source_read", { file: "servers.json" })).isError, true, "só fontes AdvPL/TLPP");

    // O agente aparece no log de atividade com o nome que o cliente MCP declarou.
    const d = await DaemonClient.connect({ kind: "cli" }, { autoStart: false });
    const activity = await d.request<{ caller: { kind: string; name: string }; op: string }[]>("activity");
    assert.ok(activity.some((a) => a.op === "compile" && a.caller.kind === "agent" && a.caller.name === "teste-agente"));
    await d.request("daemon.stop");
    d.close();
  } finally {
    await client.close();
  }
});
