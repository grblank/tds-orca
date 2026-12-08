import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInspectorFunctions, parseInspectorObjects, req } from "../protocol";
import { fromFileUri, toFileUri } from "../paths";
import { accessAllows, ServerStore, suggestTier } from "../servers";

test("connect monta o mesmo payload do TDS-VSCode", () => {
  const r = req.connect({
    serverName: "Homolog",
    id: "abc",
    type: "totvs_server_protheus",
    address: "10.0.0.2",
    port: 1235,
    build: "7.00.240223P",
    secure: true,
    environment: "teste",
  });
  assert.equal(r.method, "$totvsserver/connect");
  assert.deepEqual(r.params, {
    connectionInfo: {
      connType: 3,
      serverName: "Homolog",
      identification: "abc",
      serverType: 1,
      server: "10.0.0.2",
      port: 1235,
      build: "7.00.240223P",
      bSecure: 1,
      environment: "teste",
      autoReconnect: true,
    },
  });
});

test("patchApply: validar = applyScope none; aplicar antigos = all", () => {
  const ctx = { token: "t", environment: "e" };
  const v = req.patchApply(ctx, "file:///p.ptm", { validateOnly: true }).params.patchApplyInfo as Record<string, unknown>;
  assert.equal(v.isValidOnly, true);
  assert.equal(v.applyScope, "none");
  const a = req.patchApply(ctx, "file:///p.ptm", { applyOld: true }).params.patchApplyInfo as Record<string, unknown>;
  assert.equal(a.applyScope, "all");
  assert.equal(a.authorizationToken, "");
});

test("parsers do inspetor seguem as regex do TDS", () => {
  assert.deepEqual(parseInspectorObjects(["MATA010.PRW (01/02/2024 10:00:00) FF"])[0], {
    source: "MATA010.PRW",
    date: "01/02/2024 10:00:00",
    sourceStatus: "F",
    rpoStatus: "F",
  });
  const f = parseInspectorFunctions(["U_TESTE (TESTE.PRW:12) TF", "#NONE#STATICFN#NONE# (X.PRW:3) FF"], true);
  assert.equal(f.length, 1);
  assert.deepEqual(f[0], { function: "U_TESTE", source: "TESTE.PRW", line: 12, sourceStatus: "T", rpoStatus: "F" });
});

test("URIs de arquivo no formato do vscode.Uri", () => {
  assert.equal(toFileUri("/home/a b/x.prw"), "file:///home/a%20b/x.prw");
  assert.equal(fromFileUri("file:///home/a%20b/x.prw"), "/home/a b/x.prw");
});

test("sem tipo é produção para agentes; o tipo libera", () => {
  assert.equal(suggestTier("Producao", "atualizacao"), "production");
  assert.equal(suggestTier("x", "PRODUÇÃO"), "production");
  assert.equal(suggestTier("homolog", "teste"), "homolog");
  assert.equal(suggestTier("Dev local", "p12"), "development");
  assert.equal(suggestTier("Servidor", "atualizacao"), null);
  assert.ok(accessAllows("admin", "compile"));
  assert.ok(!accessAllows("read", "compile"));

  const dir = mkdtempSync(join(tmpdir(), "tdso-"));
  const tds = join(dir, "servers.json");
  writeFileSync(
    tds,
    JSON.stringify({
      configurations: [
        { id: "p", name: "Producao", address: "a", port: 1, environments: ["atualizacao"] },
        { id: "h", name: "Homolog", address: "b", port: 2, environments: ["teste"] },
      ],
    })
  );
  process.env.TDSO_HOME = join(dir, "home");
  process.env.TDSO_TDS_SERVERS = tds;
  const store = new ServerStore();
  const prod = store.find("producao")!;
  const hml = store.find("h")!;
  // Sem tipo, até homologação fica só leitura: a sugestão não vale até a pessoa confirmar.
  assert.equal(store.agentAccess(prod, "atualizacao"), "read");
  assert.equal(store.agentAccess(hml, "teste"), "read");
  store.setTier("h", "teste", "homolog");
  assert.equal(store.agentAccess(hml, "teste"), "compile");
  store.setAgentAccess("h", "admin", "teste");
  assert.equal(store.agentAccess(hml, "teste"), "admin");
  assert.equal(store.agentAccess(prod, "atualizacao"), "read");
});
