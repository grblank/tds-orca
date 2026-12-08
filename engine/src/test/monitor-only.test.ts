import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, OpError, type Caller, type SessionInfo } from "../engine";
import { fakeToken } from "./fake-advpls";

/**
 * Servidor "só monitorar" (a produção que não se compila daqui): compilar, aplicar pacote e alterar o RPO
 * são recusados para todos, pessoas inclusive; o monitor e as consultas seguem. Com o simulador do advpls.
 */
test("só monitorar: bloqueia o que altera o servidor, até para pessoas; monitor segue", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "tdso-monitor-only-"));
  const inc = join(dir, "include");
  mkdirSync(inc);
  const src = join(dir, "MATA010X.prw");
  writeFileSync(src, Buffer.from([...Buffer.from("User Function MATA010X()\r\n// a"), 0xe7, 0xe3, 0x6f, ...Buffer.from("\r\nReturn\r\n")]));
  const log = join(dir, "advpls.log");
  const tds = join(dir, "servers.json");
  writeFileSync(
    tds,
    JSON.stringify({
      configurations: [
        { id: "srv-prod", name: "Producao", type: "totvs_server_protheus", address: "127.0.0.1", port: 1200, buildVersion: "7.00.240223P", secure: true, includes: [inc], environments: ["producao"], environment: "producao", username: "admin" },
      ],
      savedTokens: [["srv-prod:producao", { id: "srv-prod", token: fakeToken("admin", "producao") }]],
    })
  );
  Object.assign(process.env, {
    TDSO_HOME: join(dir, "home"),
    TDSO_TDS_SERVERS: tds,
    TDSO_ADVPLS: join(__dirname, "fake-advpls.js"),
    TDSO_FAKE: JSON.stringify({ log }),
  });
  const calls = (): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).method) : []);

  const human: Caller = { kind: "human", cwd: dir };
  const agent: Caller = { kind: "agent", name: "teste", cwd: dir };
  const engine = new Engine();
  await engine.start();
  const call = <T = any>(m: string, p: Record<string, unknown>, c: Caller = human) => engine.call(m, p, c) as Promise<T>;
  const rejects = async (p: Promise<unknown>, code: string, msg?: RegExp) => {
    const e = await p.then(
      () => assert.fail("deveria falhar"),
      (x: OpError) => x
    );
    assert.equal(e.code, code, e.message);
    if (msg) assert.match(e.message, msg);
    return e;
  };
  const view = async () => (await call("inventory", {})).servers.find((s: { id: string }) => s.id === "srv-prod");

  try {
    const s = await call<SessionInfo>("session.connect", { server: "Producao" });
    assert.equal(s.monitorOnly, false);

    // Agente pode marcar (só aperta); a sessão aberta já passa a valer.
    const r = await call("servers.setMonitorOnly", { server: "Producao", on: true }, agent);
    assert.equal(r.monitorOnly, true);
    assert.equal(engine.sessionInfo()?.monitorOnly, true);
    assert.equal((await view()).monitorOnly, true);

    // Nem a pessoa compila, aplica pacote ou mexe no RPO; nada disso chega ao AppServer.
    const before = calls().length;
    await rejects(call("compile", { files: [src] }), "denied", /só monitorar.*compilar/);
    await rejects(call("patch.apply", { files: [src] }), "denied", /aplicar pacote/);
    await rejects(call("rpo.delete", { programs: ["MATA010X.PRW"] }), "denied");
    await rejects(call("rpo.defrag", {}), "denied");
    await rejects(call("rpo.revalidate", {}), "denied");
    assert.deepEqual(calls().slice(before), [], "nenhum pedido ao advpls");
    assert.ok(engine.activity().some((a) => a.op === "compile" && !a.ok && /só monitorar/.test(a.summary)));

    // Monitor e consultas continuam.
    assert.equal((await call<unknown[]>("monitor.users", {})).length, 2);
    assert.ok(await call("rpo.info", {}));

    // Desmarcar é com uma pessoa.
    await rejects(call("servers.setMonitorOnly", { server: "Producao", on: false }, agent), "denied", /pessoa/);
    await rejects(call("servers.update", { server: "Producao", monitorOnly: false }, agent), "denied");
    await call("servers.setMonitorOnly", { server: "Producao", on: false });
    assert.equal(engine.sessionInfo()?.monitorOnly, false);
    const c = await call("compile", { files: [src] });
    assert.equal(c.ok, true, "liberado, compila");

    // tds-orca.yaml: marcar vale na hora; tirar do arquivo não desmarca (só uma pessoa, depois).
    const yaml = join(dir, "tds-orca.yaml");
    writeFileSync(yaml, "version: 1\nservers:\n  - id: srv-prod\n    name: Producao\n    address: 127.0.0.1\n    port: 1200\n    monitorOnly: true\n    environments:\n      producao: production\n");
    assert.equal((await view()).monitorOnly, true);
    await rejects(call("servers.setMonitorOnly", { server: "Producao", on: false }), "invalid_params", /tds-orca\.yaml/);
    writeFileSync(yaml, "version: 1\nservers:\n  - id: srv-prod\n    name: Producao\n    address: 127.0.0.1\n    port: 1200\n    environments:\n      producao: production\n");
    assert.equal((await view()).monitorOnly, true, "um agente apagar a linha do arquivo não libera");
    await call("servers.setMonitorOnly", { server: "Producao", on: false });
    assert.equal((await view()).monitorOnly, false);

    // Cadastro já marcado, e o compartilhar leva a marca para a equipe.
    const added = await call("servers.add", { name: "Prod2", address: "10.0.0.9", port: 1200, monitorOnly: true }, agent);
    assert.equal(added.monitorOnly, true);
    await call("project.share", { servers: ["Prod2"] });
    assert.match(readFileSync(yaml, "utf8"), /monitorOnly: true/);
  } finally {
    await engine.stop();
  }
});
