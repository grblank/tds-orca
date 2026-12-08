import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Engine, OpError, type Caller, type CompileOutcome, type SessionInfo } from "../engine";
import { fakeToken } from "./fake-advpls";

/** Conexão, login salvo e política com o simulador do advpls (sem AppServer). */
test("login como no TDS-VSCode: token salvo, senha uma vez, política por tipo", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "tdso-sess-"));
  const inc = join(dir, "include");
  mkdirSync(inc);
  const log = join(dir, "advpls.log");
  const tds = join(dir, "servers.json");
  writeFileSync(
    tds,
    JSON.stringify({
      configurations: [
        { id: "srv-prod", name: "Producao", type: "totvs_server_protheus", address: "127.0.0.1", port: 1243, buildVersion: "7.00.240223P", secure: true, includes: [inc], environments: ["atualizacao"], environment: "atualizacao", username: "admin" },
        { id: "srv-hml", name: "homolog", type: "totvs_server_protheus", address: "127.0.0.2", port: 1255, buildVersion: "7.00.240223P", secure: true, includes: [inc], environments: ["teste"], username: "admin" },
        { id: "srv-dev", name: "Dev", type: "totvs_server_protheus", address: "127.0.0.3", port: 1300, buildVersion: "7.00.240223P", secure: false, includes: [inc], environments: ["p12"] },
      ],
      savedTokens: [["srv-prod:atualizacao", { id: "srv-prod", token: fakeToken("admin", "atualizacao") }]],
    })
  );
  const tdsHash = createHash("sha256").update(readFileSync(tds)).digest("hex");
  Object.assign(process.env, {
    TDSO_HOME: join(dir, "home"),
    TDSO_TDS_SERVERS: tds,
    TDSO_ADVPLS: join(__dirname, "fake-advpls.js"),
    TDSO_FAKE: JSON.stringify({ log, down: [1999], noAuth: [1300] }),
  });
  const requests = (): { method: string; params: any }[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  const calls = () => requests().map((r) => r.method);

  const human: Caller = { kind: "human", cwd: dir };
  const agent: Caller = { kind: "agent", name: "teste", cwd: dir };
  const engine = new Engine();
  await engine.start();
  const call = <T = any>(m: string, p: Record<string, unknown>, c: Caller = human) => engine.call(m, p, c) as Promise<T>;
  const rejects = async (p: Promise<unknown>, code: string) => {
    const e = await p.then(
      () => assert.fail("deveria falhar"),
      (x: OpError) => x
    );
    assert.equal(e.code, code, e.message);
    return e;
  };

  try {
    // 1. Login salvo do TDS-VSCode: entra sem senha, sem autenticar de novo.
    const s1 = await call<SessionInfo>("session.connect", { server: "Producao" });
    assert.equal(s1.via, "saved-login");
    assert.equal(s1.environment, "atualizacao", "usa o último ambiente do TDS");
    assert.equal(s1.user, "admin");
    assert.equal(s1.agentAccess, "read", "sem tipo = produção");
    assert.ok(calls().includes("$totvsserver/reconnect"));
    assert.ok(!calls().includes("$totvsserver/authentication"));
    const sessions = join(dir, "home", "sessions.json");
    assert.ok(existsSync(sessions), "token renovado guardado no tds-orca");
    if (process.platform !== "win32") assert.equal(statSync(sessions).mode & 0o777, 0o600);
    assert.ok(!JSON.stringify(engine.sessionInfo()).includes("fake."), "status não expõe token");

    // 2. Sem login salvo: pede senha, já sabendo o usuário.
    const e = await rejects(call("session.connect", { server: "homolog", environment: "teste" }), "needs_password");
    assert.equal(e.data?.user, "admin");
    const wrong = await rejects(call("session.connect", { server: "homolog", environment: "teste", password: "errada" }), "needs_password");
    assert.equal(wrong.data?.rejected, true);
    const s2 = await call<SessionInfo>("session.connect", { server: "homolog", environment: "teste", password: "senha" });
    assert.equal(s2.via, "password");
    await call("session.disconnect", {});
    // 3. Da segunda vez, entra sozinho.
    const s3 = await call<SessionInfo>("session.connect", { server: "homolog", environment: "teste" });
    assert.equal(s3.via, "saved-login");

    // 4. Agentes: não conectam, não afrouxam tipo; marcar produção pode.
    await rejects(call("session.connect", { server: "homolog", environment: "teste" }, agent), "denied");
    await rejects(call("environment.setTier", { server: "homolog", environment: "teste", tier: "homolog" }, agent), "denied");
    const src = join(dir, "teste.prw");
    writeFileSync(src, Buffer.from("User Function Teste()\r\nReturn\r\n", "latin1"));
    await rejects(call("compile", { files: [src] }, agent), "denied");

    // A pessoa classifica: a sessão aberta já muda.
    await call("environment.setTier", { server: "homolog", environment: "teste", tier: "homolog" });
    assert.equal(engine.sessionInfo()?.agentAccess, "compile");
    assert.equal(engine.sessionInfo()?.tier, "homolog");
    const ok = await call<CompileOutcome>("compile", { files: [src] }, agent);
    assert.equal(ok.ok, true);
    writeFileSync(src, Buffer.from("User Function Teste() #erro\r\n", "latin1"));
    const bad = await call<CompileOutcome>("compile", { files: [src] }, agent);
    assert.equal(bad.errors, 1);
    assert.equal(bad.diagnostics[0].line, 1);

    // Apagar do RPO por pasta, como o "Excluir do RPO" do explorer do TDS: a pasta vira a lista de fontes.
    const pasta = join(dir, "fontes");
    mkdirSync(join(pasta, "sub"), { recursive: true });
    writeFileSync(join(pasta, "a.prw"), Buffer.from("User Function A()\r\nReturn\r\n", "latin1"));
    writeFileSync(join(pasta, "sub", "b.tlpp"), Buffer.from("User Function B()\r\nReturn\r\n", "latin1"));
    writeFileSync(join(pasta, "leia.txt"), "x");
    await rejects(call("rpo.delete", { files: [pasta] }, agent), "denied");
    assert.ok(!calls().includes("$totvsserver/deletePrograms"), "agente com acesso compile não apaga");
    const del = await call<{ deleted: number; programs: string[] }>("rpo.delete", { files: [pasta] });
    assert.equal(del.deleted, 2);
    assert.deepEqual(del.programs.map((f) => basename(f)).sort(), ["a.prw", "b.tlpp"]);
    assert.ok(calls().includes("$totvsserver/deletePrograms"));

    // Monitor: agente com acesso compile só olha; a pessoa desconecta, avisa e bloqueia.
    const users = await call<{ username: string; threadId: number }[]>("monitor.users", {}, agent);
    assert.equal(users.length, 2, "o monitor usa a conexão de monitor (connType 13), não a de compilação");
    assert.deepEqual(await call("monitor.status", {}, agent), { locked: false });
    const monitorConn = requests().filter((r) => r.method === "$totvsserver/reconnect" && r.params.reconnectInfo.connType === 13);
    assert.equal(monitorConn.length, 1, "uma conexão de monitor por sessão");
    assert.match(monitorConn[0].params.reconnectInfo.serverName, /_monitor$/);
    await rejects(call("monitor.kill", { users: [users[0]] }, agent), "denied");
    await rejects(call("monitor.message", { users, message: "oi" }, agent), "denied");
    await rejects(call("monitor.lock", { lock: true }, agent), "denied");
    assert.ok(!calls().includes("$totvsmonitor/killUser") && !calls().includes("$totvsmonitor/appKillUser"));
    const kill = await call("monitor.kill", { users: [users[0]] });
    assert.equal(kill.count, 1);
    assert.ok(calls().includes("$totvsmonitor/appKillUser"), "sem now: pede ao programa para encerrar");
    await call("monitor.kill", { users: [users[1]], now: true });
    assert.ok(calls().includes("$totvsmonitor/killUser"));
    assert.equal((await call("monitor.message", { users, message: "Atualização às 12h" })).sent, 2);
    await rejects(call("monitor.kill", { users: [] }), "invalid_params");
    assert.deepEqual(await call("monitor.lock", { lock: true }), { locked: true });
    assert.deepEqual(await call("monitor.status", {}, agent), { locked: true });
    await call("monitor.lock", { lock: false });

    const r = await call<{ tier: string }[]>("environment.setTier", { items: [{ server: "Producao", environment: "atualizacao", tier: "production" }] }, agent);
    assert.equal(r[0].tier, "production");
    await rejects(call("policy.set", { server: "homolog", access: "admin" }, agent), "denied");

    // 5. Cadastro pelo agente: testa o AppServer antes de gravar.
    const added = await call("servers.add", { name: "Novo", address: "10.9.9.9", port: 1400, group: "ERP" }, agent);
    assert.equal(added.buildVersion, "7.00.240223P");
    await rejects(call("servers.add", { name: "Fora", address: "10.9.9.9", port: 1999 }, agent), "failed");
    const ini = join(dir, "appserver.ini");
    writeFileSync(ini, "[P12]\r\nSourcePath=C:\\apo\r\n[P12_TST]\r\nSourcePath=C:\\apo2\r\n[TCP]\r\nPort=1400\r\n");
    const imp = await call("environment.importIni", { server: "Novo", file: ini }, agent);
    assert.deepEqual(imp.added, ["P12", "P12_TST"]);
    assert.equal(imp.portMatches, true);

    // 6. Servidor sem autenticação: entra direto e não guarda token.
    const s4 = await call<SessionInfo>("session.connect", { server: "Dev" });
    assert.equal(s4.via, "no-auth");

    // Parar o AppServer: só pessoa, mesmo com acesso admin.
    await call("policy.set", { server: "Dev", environment: "p12", access: "admin" });
    await rejects(call("server.stop", {}, agent), "denied");
    assert.deepEqual(await call("server.stop", {}), { stopped: true });
    assert.equal(engine.sessionInfo(), null, "sem servidor, sem sessão");

    const doc = await call("doctor", { probe: true });
    assert.ok(doc.checks.some((c: { title: string }) => /Novo .* respondeu/.test(c.title)));

    const activity = engine.activity();
    assert.ok(activity.some((a) => a.op === "servers.add" && a.caller.kind === "agent" && a.ok));
    assert.ok(activity.some((a) => a.op === "session.connect" && a.caller.kind === "agent" && !a.ok));
    assert.equal(createHash("sha256").update(readFileSync(tds)).digest("hex"), tdsHash, "TDS-VSCode intocado");
  } finally {
    await engine.stop();
  }
});
