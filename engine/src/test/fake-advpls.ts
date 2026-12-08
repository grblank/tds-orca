/**
 * Simulador do advpls para testes (TDSO_ADVPLS=dist/test/fake-advpls.js). Fala o mesmo JSON-RPC por stdio.
 *
 * TDSO_FAKE (JSON) configura o "AppServer":
 *   password    senha aceita (padrão "senha")
 *   down        portas que não respondem
 *   noAuth      portas que não pedem autenticação
 *   build       build devolvido na validação
 *   log         arquivo onde cada pedido é registrado (JSON por linha, senha mascarada)
 *
 * Tokens: "fake.<base64url({user, env})>" valem para reconexão; qualquer outro é recusado.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as rpc from "vscode-jsonrpc/node";

interface FakeConfig {
  password?: string;
  down?: number[];
  noAuth?: number[];
  build?: string;
  log?: string;
}

const cfg: FakeConfig = JSON.parse(process.env.TDSO_FAKE || "{}");
const BUILD = cfg.build ?? "7.00.240223P";

export function fakeToken(user: string, env: string, monitor = false): string {
  return `fake.${Buffer.from(JSON.stringify({ user, env, n: Math.random(), ...(monitor ? { m: 1 } : {}) })).toString("base64url")}`;
}
function readToken(t: unknown): { user: string; env: string; m?: number } | undefined {
  if (typeof t !== "string" || !t.startsWith("fake.")) return undefined;
  try {
    return JSON.parse(Buffer.from(t.slice(5), "base64url").toString());
  } catch {
    return undefined;
  }
}

if (require.main === module) {
  const conn = rpc.createMessageConnection(new rpc.StreamMessageReader(process.stdin), new rpc.StreamMessageWriter(process.stdout));
  const pending = new Map<string, { port: number; env: string }>();
  let locked = false;
  const NO_MONITOR = "Conexão sem permissão de monitor";
  const isMonitor = (t: unknown) => readToken(t)?.m === 1;

  const log = (method: string, params: any) => {
    if (!cfg.log) return;
    const safe = JSON.parse(JSON.stringify(params ?? null));
    if (safe?.authenticationInfo?.password !== undefined) safe.authenticationInfo.password = "***";
    appendFileSync(cfg.log, JSON.stringify({ method, params: safe }) + "\n");
  };

  const handlers: Record<string, (p: any) => unknown> = {
    initialize: () => ({ capabilities: {}, serverInfo: { name: "fake-advpls", version: "0.0" } }),
    shutdown: () => null,
    "$totvsserver/validation": (p) => {
      const port = Number(p.validationInfo?.port);
      return cfg.down?.includes(port) ? { build: "", secure: 0 } : { build: BUILD, secure: 1 };
    },
    "$totvsserver/connect": (p) => {
      const ci = p.connectionInfo;
      if (cfg.down?.includes(Number(ci.port))) throw new rpc.ResponseError(1, "Could not connect to server");
      const token = `conn.${Math.random().toString(36).slice(2)}`;
      pending.set(token, { port: Number(ci.port), env: ci.environment });
      const noAuth = cfg.noAuth?.includes(Number(ci.port));
      return { connectionToken: noAuth ? fakeToken("", ci.environment) : token, needAuthentication: !noAuth };
    },
    "$totvsserver/authentication": (p) => {
      const a = p.authenticationInfo;
      if (!pending.has(a.connectionToken)) throw new rpc.ResponseError(2, "invalid connection");
      if (a.password !== (cfg.password ?? "senha")) throw new rpc.ResponseError(3, "Usuário ou senha inválidos");
      return { connectionToken: fakeToken(a.user, a.environment) };
    },
    "$totvsserver/reconnect": (p) => {
      const t = readToken(p.reconnectInfo?.connectionToken);
      if (!t) throw new rpc.ResponseError(4, "Token inválido");
      return { connectionToken: fakeToken(t.user, t.env, p.reconnectInfo?.connType === 13), environment: t.env, user: t.user };
    },
    "$totvsserver/disconnect": () => ({ message: "OK" }),
    "$totvsserver/compilation": (p) => {
      const infos = [];
      for (const uri of p.compilationInfo.fileUris as string[]) {
        const file = fileURLToPath(uri);
        const text = readFileSync(file, "latin1");
        const bad = /#erro/i.test(text);
        if (bad) {
          void conn.sendNotification("textDocument/publishDiagnostics", {
            uri,
            diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, severity: 1, message: "Erro de sintaxe" }],
          });
        }
        infos.push({ status: bad ? "ERROR" : "SUCCESS", filePath: uri, message: bad ? "Erro de sintaxe" : "" });
      }
      return { returnCode: 0, compileInfos: infos };
    },
    "$totvsserver/rpoInfo": () => ({ environment: "fake", rpoVersion: "1", dateGeneration: "2026-01-01", rpoPatchs: [] }),
    // Como o AppServer real: com o token da sessão de compilação (connType 3), o monitor vem vazio e "bloqueado".
    "$totvsmonitor/getUsers": (p) => !isMonitor(p.getUsersInfo?.connectionToken) ? { mntUsers: [] } : ({
      mntUsers: [
        { username: "usuario1", computerName: "PC01", threadId: 101, server: "srv", environment: "teste", mainName: "SIGAFAT", loginTime: "08:00", elapsedTime: "01:00:00", inactiveTime: "00:05:00", memUsed: 1024 },
        { username: "usuario2", computerName: "PC02", threadId: 102, server: "srv", environment: "teste", mainName: "SIGACOM", loginTime: "09:00", elapsedTime: "00:30:00", inactiveTime: "00:00:10", memUsed: 2048 },
      ],
    }),
    "$totvsmonitor/getConnectionStatus": (p) => ({ status: isMonitor(p.getConnectionStatusInfo?.connectionToken) ? !locked : false }),
    "$totvsmonitor/setConnectionStatus": (p) => {
      if (!isMonitor(p.setConnectionStatusInfo?.connectionToken)) return { message: NO_MONITOR };
      locked = !p.setConnectionStatusInfo.status;
      return { message: "OK" };
    },
    "$totvsmonitor/sendUserMessage": (p) => ({ message: isMonitor(p.sendUserMessageInfo?.connectionToken) ? "OK" : NO_MONITOR }),
    "$totvsmonitor/killUser": (p) => ({ message: isMonitor(p.killUserInfo?.connectionToken) ? "OK" : NO_MONITOR }),
    "$totvsmonitor/appKillUser": (p) => ({ message: isMonitor(p.appKillUserInfo?.connectionToken) ? "OK" : NO_MONITOR }),
    "$totvsserver/stopServer": (p) => ({ message: isMonitor(p.stopServerInfo?.connectionToken) ? "OK" : NO_MONITOR }),
    "$totvsserver/serverInformations": () => ({
      message: "OK",
      serverInformations: {
        server: { serverDetectedType: 1, environmentDetectedType: 1 },
        permissions: { operation: ["COMPILE", "MONITOR"], text: ["Compilar", "Monitor"] },
      },
    }),
  };

  conn.onRequest((method: string, params: unknown) => {
    log(method, params);
    const h = handlers[method];
    return h ? h(params) : {};
  });
  conn.onNotification("exit", () => process.exit(0));
  conn.onNotification(() => undefined);
  conn.listen();
}
