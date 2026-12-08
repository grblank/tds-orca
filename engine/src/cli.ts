#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { DaemonClient, DaemonError } from "./client";
import type { Caller, CompileOutcome, EngineEvent } from "./engine";
import { inventoryLines, TIER_SHORT } from "./format";

const HELP = `tdso: TDS para ORCA IDE e agentes de IA

Servidores e ambientes (os do TDS-VSCode aparecem sozinhos, com grupos, último usuário e login salvo)
  tdso servers                                 árvore com tipo de cada ambiente e avisos
  tdso server add <nome> <endereço> <porta> [--group <grupo>] [--include <pasta>]... [--env <ambiente>]...
                                               [--type protheus|logix|totvstec] [--monitor-only]
  tdso server monitor-only <servidor> on|off   só monitorar: recusa compilar, aplicar pacote e alterar o RPO
  tdso server set <servidor> [--name <n>] [--group <g>] [--include <pasta>]...
  tdso server remove <servidor>                os do TDS-VSCode só deixam de aparecer aqui
  tdso server link <servidor> <mesmo-que>      dois cadastros do mesmo AppServer (dividem tipo e política)
  tdso server unlink <servidor> | tdso server not-same <servidor> <outro>
  tdso env add <servidor> <ambiente>...        ou: tdso env import <servidor> <appserver.ini> [--dry-run]
  tdso env remove <servidor> <ambiente>
  tdso env tier <servidor> <ambiente> <production|homolog|development|none>
  tdso env accept-suggestions                  aceita o tipo sugerido pelo nome em todos sem tipo
  tdso share [<servidor>...]                   grava tds-orca.yaml no repositório para a equipe (sem senhas)
  tdso accept                                  aceita os tipos do tds-orca.yaml que liberam mais para agentes
  tdso doctor [--probe]                        confere instalação, cadastro e (com --probe) cada AppServer
  tdso validate <endereço> <porta>             testa o AppServer e descobre o build

Sessão
  tdso status                                  servidor/ambiente conectado
  tdso connect <servidor> [ambiente] [--user <u>] [--rpo-token-file <arq>] [--no-remember]
                                               entra com o login salvo (do tds-orca ou do TDS-VSCode);
                                               sem ele, pede a senha (ou TDSO_PASSWORD / --password-stdin)
  tdso disconnect
  tdso forget <servidor> <ambiente>            apaga o login salvo pelo tds-orca

Desenvolvimento
  tdso compile <arquivo|pasta>... [--syntax-only] [--no-recompile] [--commit-with-warnings]

Pacotes
  tdso patch info <arquivo>
  tdso patch validate <arquivo>
  tdso patch apply <arquivo>... [--apply-old] [--continue-on-error] --yes
  tdso patch generate --programs <a,b,...> --dest <pasta> [--name <nome>]

RPO e servidor
  tdso rpo info
  tdso rpo objects   [--filter <texto>] [--limit <n>] [--tres]
  tdso rpo functions [--filter <texto>] [--limit <n>] [--all]
  tdso rpo check                               integridade
  tdso rpo revalidate --yes
  tdso rpo defrag [--pack-patch-info] --yes
  tdso rpo delete <programa|arquivo|pasta>... --yes   arquivos e pastas locais viram os fontes que contêm
  tdso monitor users

Agentes de IA
  tdso policy set <servidor> <none|read|compile|admin> [--env <ambiente>]
  tdso activity [--limit <n>]                  o que pessoas e agentes fizeram nesta sessão
  tdso mcp                                     servidor MCP (stdio) para agentes
  tdso events                                  acompanha eventos do daemon (JSON por linha)

Daemon
  tdso daemon [--idle <minutos>]               normalmente sobe sozinho
  tdso daemon stop

Opções gerais: --json (saída para máquinas), --version
Códigos de saída: 0 ok, 1 erro, 2 compilação com erros, 3 negado pela política, 4 sem conexão, 5 precisa de senha`;

interface Args {
  _: string[];
  flags: Record<string, string | boolean | string[]>;
}

function parse(argv: string[]): Args {
  const out: Args = { _: [], flags: {} };
  const multi = new Set(["include", "env"]);
  const valued = new Set([
    "include", "env", "user", "type", "filter", "limit", "programs", "dest", "name", "idle", "rpo-token-file", "group",
  ]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split("=", 2);
      const v = inline ?? (valued.has(k) ? argv[++i] : true);
      if (multi.has(k)) ((out.flags[k] ??= []) as string[]).push(String(v));
      else out.flags[k] = v;
    } else out._.push(a);
  }
  return out;
}

/** Agente em terminal: Claude Code, Codex e afins marcam o ambiente; TDSO_CALLER=agent força. */
export function detectCaller(): Caller {
  // O plugin ORCA injeta TDSO_CALLER=agent e TDSO_AGENT_NAME em todo agente que o ORCA lança.
  const forced = process.env.TDSO_CALLER;
  const name = process.env.TDSO_AGENT_NAME || "terminal";
  const cwd = process.cwd();
  if (forced === "agent") return { kind: "agent", name, cwd };
  // Não há "TDSO_CALLER=human": marcas de agente sempre vencem, senão bastaria uma variável para se passar por pessoa.
  const agentEnv = ["CLAUDECODE", "CODEX_SANDBOX", "CODEX_THREAD_ID", "GEMINI_CLI", "CURSOR_AGENT", "OPENCODE"];
  const hit = agentEnv.find((k) => process.env[k]);
  return hit ? { kind: "agent", name: hit.toLowerCase(), cwd } : { kind: "cli", name: "terminal", cwd };
}

/** Senha dada de antemão (variável ou stdin). Sem ela, primeiro tenta o login salvo. */
function givenPassword(args: Args): string | undefined {
  if (process.env.TDSO_PASSWORD !== undefined) return process.env.TDSO_PASSWORD;
  if (args.flags["password-stdin"]) return readFileSync(0, "utf8").replace(/\r?\n$/, "");
  return undefined;
}

async function askPassword(prompt: string): Promise<string | undefined> {
  if (!process.stdin.isTTY) return undefined;
  process.stdout.write(prompt);
  return new Promise((resolve) => {
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let pw = "";
    const onData = (ch: string) => {
      if (ch === "\r" || ch === "\n" || ch === "\u0004") {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off("data", onData);
        process.stdout.write("\n");
        resolve(pw);
      } else if (ch === "\u0003") process.exit(130);
      else if (ch === "\u007f") pw = pw.slice(0, -1);
      else pw += ch;
    };
    stdin.on("data", onData);
  });
}

function requireYes(args: Args, what: string): void {
  if (!args.flags.yes) throw new DaemonError("invalid_params", `${what} altera o servidor. Repita com --yes para confirmar.`);
}

function printCompile(r: CompileOutcome): void {
  for (const f of r.files) console.log(`${f.status.padEnd(6)} ${f.file}${f.message ? `: ${f.message}` : ""}`);
  for (const d of r.diagnostics) console.log(`${d.file}:${d.line}:${d.column}: ${d.severity}: ${d.message}`);
  console.log(r.ok ? `Compilado: ${r.files.length} arquivo(s), ${r.warnings} aviso(s).` : `Falhou: ${r.errors} erro(s), ${r.warnings} aviso(s).`);
}

function print(json: boolean, value: unknown, human?: () => void): void {
  if (json || !human) console.log(JSON.stringify(value, null, 2));
  else human();
}

async function main(argv: string[]): Promise<number> {
  const args = parse(argv);
  const [cmd, sub, ...rest] = args._;
  const json = !!args.flags.json;

  if (cmd === "version" || args.flags.version) {
    const pkg = JSON.parse(readFileSync(require.resolve("../package.json"), "utf8"));
    console.log(`tdso ${pkg.version} (${__dirname})`);
    return 0;
  }
  if (!cmd || cmd === "help" || args.flags.help) {
    console.log(HELP);
    return 0;
  }
  if (cmd === "daemon" && sub !== "stop") {
    const { runDaemon } = require("./daemon") as typeof import("./daemon");
    try {
      await runDaemon({ idleMinutes: args.flags.idle ? Number(args.flags.idle) : undefined });
    } catch (e) {
      console.error(`Erro: ${(e as Error).message}`);
      process.exit(1);
    }
    return -1; // continua rodando
  }
  if (cmd === "mcp") {
    const { runMcp } = require("./mcp") as typeof import("./mcp");
    await runMcp();
    return -1;
  }

  const c = await DaemonClient.connect(detectCaller(), { autoStart: !(cmd === "daemon" && sub === "stop"), subscribe: cmd === "events" });
  try {
    switch (cmd) {
      case "daemon":
        await c.request("daemon.stop");
        return 0;
      case "events":
        c.on("event", (e: EngineEvent) => console.log(JSON.stringify(e)));
        await new Promise<void>((r) => c.on("close", () => r()));
        return 0;
      case "status": {
        const s = await c.request("status");
        print(json, s, () => {
          console.log(`advpls: ${s.advpls?.name ?? "?"} ${s.advpls?.version ?? ""}`);
          if (!s.session) console.log("Nenhum servidor conectado.");
          else
            console.log(
              `Conectado: ${s.session.serverName} (${s.session.address}:${s.session.port}) ambiente ${s.session.environment}` +
                ` como ${s.session.user || "?"}, build ${s.session.build}. ` +
                `Tipo: ${s.session.tier ? TIER_SHORT[s.session.tier] : "sem tipo"}. Agentes: ${s.session.agentAccess}`
            );
          if (s.busy) console.log(`Em andamento: ${s.busy}`);
        });
        return 0;
      }
      case "servers": {
        const inv = await c.request("inventory");
        print(json, inv, () => console.log(inventoryLines(inv).join("\n")));
        return 0;
      }
      case "server": {
        const includes = args.flags.include as string[] | undefined;
        const group = args.flags.group as string | undefined;
        if (sub === "add") {
          if (rest.length < 3) throw new DaemonError("invalid_params", "Uso: tdso server add <nome> <endereço> <porta>");
          const r = await c.request("servers.add", {
            name: rest[0],
            address: rest[1],
            port: Number(rest[2]),
            group,
            type: args.flags.type ?? "protheus",
            includes: includes ?? [],
            environments: args.flags.env ?? [],
            monitorOnly: !!args.flags["monitor-only"],
          });
          print(json, r, () => console.log(`Servidor ${r.name} adicionado (build ${r.buildVersion})${r.monitorOnly ? ", só para monitorar" : ""}.`));
          return 0;
        }
        if (sub === "set") {
          const r = await c.request("servers.update", { server: rest[0], name: args.flags.name, group, includes });
          print(json, r, () => console.log(`Servidor ${r.name} atualizado.`));
          return 0;
        }
        if (sub === "monitor-only") {
          if (!rest[0] || !["on", "off"].includes(rest[1] ?? "on")) throw new DaemonError("invalid_params", "Uso: tdso server monitor-only <servidor> on|off");
          const r = await c.request("servers.setMonitorOnly", { server: rest[0], on: (rest[1] ?? "on") === "on" });
          print(json, r, () =>
            console.log(r.monitorOnly ? `${r.server}: só monitorar (compilar, aplicar pacote e alterar o RPO ficam bloqueados).` : `${r.server}: liberado.`)
          );
          return 0;
        }
        if (sub === "remove") {
          const r = await c.request("servers.remove", { server: rest[0] });
          print(json, r, () =>
            console.log(r.result === "removed" ? `Servidor ${r.server} removido.` : `${r.server} não aparece mais no tds-orca (o TDS-VSCode segue com ele).`)
          );
          return 0;
        }
        if (sub === "link") {
          const r = await c.request("servers.link", { server: rest[0], sameAs: rest[1] });
          print(json, r, () => console.log(`${r.server} e ${r.sameAs} agora são o mesmo AppServer.`));
          return 0;
        }
        if (sub === "unlink") {
          print(json, await c.request("servers.unlink", { server: rest[0] }), () => console.log("Ligação desfeita."));
          return 0;
        }
        if (sub === "not-same") {
          print(json, await c.request("servers.notSame", { server: rest[0], other: rest[1] }), () => console.log("Ok, não são o mesmo."));
          return 0;
        }
        throw new DaemonError("invalid_params", "Uso: tdso server add|set|monitor-only|remove|link|unlink|not-same ...");
      }
      case "env": {
        if (sub === "add") {
          const r = await c.request("environment.add", { server: rest[0], environments: rest.slice(1) });
          print(json, r, () => console.log(`Ambientes em ${r.server}: ${r.environments.join(", ")}`));
          return 0;
        }
        if (sub === "remove") {
          print(json, await c.request("environment.remove", { server: rest[0], environment: rest[1] }), () => console.log("Removido."));
          return 0;
        }
        if (sub === "import") {
          const r = await c.request("environment.importIni", { server: rest[0], file: rest[1], dryRun: !!args.flags["dry-run"] });
          print(json, r, () => {
            console.log(`appserver.ini: ${r.environments.map((e: any) => e.name).join(", ") || "nenhum ambiente"}`);
            const list = r.added.length ? r.added : r.wouldAdd;
            console.log(list.length ? `${r.added.length ? "Adicionados" : "Adicionaria"}: ${list.join(", ")}` : "Nada novo.");
            if (r.portMatches === false) console.log(`Atenção: o ini usa a porta ${r.tcpPort}, o cadastro de ${r.server} usa outra.`);
          });
          return 0;
        }
        if (sub === "tier") {
          if (rest.length < 3) throw new DaemonError("invalid_params", "Uso: tdso env tier <servidor> <ambiente> <production|homolog|development|none>");
          const tier = rest[2] === "none" ? null : rest[2];
          const r = await c.request<any[]>("environment.setTier", { server: rest[0], environment: rest[1], tier });
          print(json, r, () =>
            r.forEach((x) => {
              console.log(`${x.server}/${x.environment}: ${x.effective ? TIER_SHORT[x.effective] : "sem tipo"} (agentes: ${x.agentAccess})`);
              if (x.tier !== x.effective) console.log(`  O tds-orca.yaml do projeto ou um cadastro ligado mantém ${TIER_SHORT[x.effective] ?? "outro tipo"}.`);
            })
          );
          return 0;
        }
        if (sub === "accept-suggestions") {
          const inv = await c.request("inventory");
          const items = inv.servers.flatMap((s: any) =>
            s.environments.filter((e: any) => !e.tier && e.suggestedTier).map((e: any) => ({ server: s.id, environment: e.name, tier: e.suggestedTier }))
          );
          if (!items.length) {
            console.log("Nenhuma sugestão pendente.");
            return 0;
          }
          const r = await c.request<any[]>("environment.setTier", { items });
          print(json, r, () => r.forEach((x) => console.log(`${x.server}/${x.environment}: ${TIER_SHORT[x.effective] ?? "sem tipo"}`)));
          return 0;
        }
        throw new DaemonError("invalid_params", "Uso: tdso env add|remove|import|tier|accept-suggestions ...");
      }
      case "share": {
        const r = await c.request("project.share", { servers: [sub, ...rest].filter(Boolean).length ? [sub, ...rest].filter(Boolean) : undefined });
        print(json, r, () =>
          console.log(`${r.created ? "Criado" : "Atualizado"} ${r.file} com ${r.servers} servidor(es). Faça commit para a equipe receber.`)
        );
        return 0;
      }
      case "accept": {
        const r = await c.request("project.accept");
        print(json, r, () => console.log(r.accepted ? `${r.accepted} tipo(s) do projeto aceitos.` : "Nada pendente."));
        return 0;
      }
      case "doctor": {
        const r = await c.request("doctor", { probe: !!args.flags.probe });
        print(json, r, () => {
          const mark = { ok: "ok  ", warn: "!   ", error: "ERRO" } as const;
          for (const ch of r.checks) {
            console.log(`${mark[ch.status as keyof typeof mark]} ${ch.title}`);
            if (ch.detail) console.log(`     ${ch.detail}`);
            if (ch.fix) console.log(`     → ${ch.fix}`);
          }
        });
        return r.ok ? 0 : 1;
      }
      case "validate": {
        const r = await c.request("servers.validate", { address: sub, port: Number(rest[0]) });
        print(json, r, () => console.log(`Build ${r.build}${r.secure ? " (conexão segura)" : ""}`));
        return 0;
      }
      case "connect": {
        if (!sub) throw new DaemonError("invalid_params", "Uso: tdso connect <servidor> [ambiente]");
        const base = {
          server: sub,
          environment: rest[0],
          user: (args.flags.user as string | undefined) ?? process.env.TDSO_USER,
          rpoToken: args.flags["rpo-token-file"] ? readFileSync(String(args.flags["rpo-token-file"]), "utf8").trim() : undefined,
          remember: !args.flags["no-remember"],
        };
        let r;
        try {
          r = await c.request("session.connect", { ...base, password: givenPassword(args) });
        } catch (e) {
          if (!(e instanceof DaemonError) || e.code !== "needs_password") throw e;
          if (e.data?.rejected && givenPassword(args) !== undefined) throw e;
          const user = String(base.user ?? e.data?.user ?? "");
          if (!json && e.data?.rejected) console.error("Usuário ou senha recusados.");
          const password = await askPassword(`${user ? `${user} @ ` : ""}${e.data?.environment ?? ""} senha: `);
          if (password === undefined) throw new DaemonError("needs_password", `${e.message} Use TDSO_PASSWORD ou --password-stdin.`);
          r = await c.request("session.connect", { ...base, environment: e.data?.environment ?? base.environment, user, password });
        }
        print(json, r, () =>
          console.log(
            `Conectado em ${r.serverName}/${r.environment} como ${r.user || "?"}` +
              `${r.via === "saved-login" ? " (login salvo)" : ""}. ` +
              `Tipo: ${r.tier ? TIER_SHORT[r.tier] : "sem tipo (tratado como produção)"}. Agentes: ${r.agentAccess}.`
          )
        );
        return 0;
      }
      case "forget":
        print(json, await c.request("session.forget", { server: sub, environment: rest[0] }), () => console.log("Login salvo apagado."));
        return 0;
      case "disconnect":
        print(json, await c.request("session.disconnect"), () => console.log("Desconectado."));
        return 0;
      case "compile": {
        const files = [sub, ...rest].filter(Boolean);
        const r = await c.request<CompileOutcome>("compile", {
          files,
          syntaxOnly: !!args.flags["syntax-only"],
          recompile: !args.flags["no-recompile"],
          commitWithErrorOrWarning: !!args.flags["commit-with-warnings"],
        });
        print(json, r, () => printCompile(r));
        return r.ok ? 0 : 2;
      }
      case "patch": {
        if (sub === "info" || sub === "validate") {
          const r = await c.request(`patch.${sub}`, { file: rest[0] });
          print(true, r);
          return 0;
        }
        if (sub === "apply") {
          requireYes(args, "Aplicar pacote");
          const r = await c.request("patch.apply", {
            files: rest,
            applyOld: !!args.flags["apply-old"],
            continueOnError: !!args.flags["continue-on-error"],
          });
          print(json, r, () => r.results.forEach((x: any) => console.log(`${x.ok ? "OK   " : "ERRO "} ${x.file} ${x.message}`)));
          return r.ok ? 0 : 1;
        }
        if (sub === "generate") {
          const r = await c.request("patch.generate", {
            programs: String(args.flags.programs ?? "").split(",").filter(Boolean),
            dest: args.flags.dest,
            name: args.flags.name,
          });
          print(true, r);
          return 0;
        }
        throw new DaemonError("invalid_params", "Uso: tdso patch info|validate|apply|generate ...");
      }
      case "rpo": {
        const filter = args.flags.filter as string | undefined;
        const limit = args.flags.limit ? Number(args.flags.limit) : undefined;
        switch (sub) {
          case "info":
            print(true, await c.request("rpo.info"));
            return 0;
          case "objects": {
            const r = await c.request("rpo.objects", { filter, limit, includeTres: !!args.flags.tres });
            print(json, r, () => {
              r.items.forEach((o: any) => console.log(`${o.source.padEnd(40)} ${o.date}`));
              console.log(`${r.items.length} de ${r.total}`);
            });
            return 0;
          }
          case "functions": {
            const r = await c.request("rpo.functions", { filter, limit, onlyPublic: !args.flags.all });
            print(json, r, () => {
              r.items.forEach((f: any) => console.log(`${f.function.padEnd(40)} ${f.source}:${f.line}`));
              console.log(`${r.items.length} de ${r.total}`);
            });
            return 0;
          }
          case "check":
            print(true, await c.request("rpo.checkIntegrity"));
            return 0;
          case "revalidate":
            requireYes(args, "Revalidar o RPO");
            print(true, await c.request("rpo.revalidate"));
            return 0;
          case "defrag":
            requireYes(args, "Desfragmentar o RPO");
            if (!json) console.log("Desfragmentando o RPO (pode demorar)...");
            print(true, await c.request("rpo.defrag", { packPatchInfo: !!args.flags["pack-patch-info"] }));
            return 0;
          case "delete":
            requireYes(args, "Apagar programas do RPO");
            {
              const { existsSync } = require("node:fs") as typeof import("node:fs");
              const files = rest.filter((x) => existsSync(x)).map((x) => require("node:path").resolve(x));
              const programs = rest.filter((x) => !existsSync(x));
              print(true, await c.request("rpo.delete", { programs, files }));
            }
            return 0;
        }
        throw new DaemonError("invalid_params", "Uso: tdso rpo info|objects|functions|check|revalidate|defrag|delete");
      }
      case "monitor":
        print(true, await c.request("monitor.users"));
        return 0;
      case "policy": {
        if (sub !== "set" || rest.length < 2) throw new DaemonError("invalid_params", "Uso: tdso policy set <servidor> <nível> [--env <ambiente>]");
        const env = (args.flags.env as string[] | undefined)?.[0];
        const r = await c.request("policy.set", { server: rest[0], access: rest[1], environment: env });
        print(json, r, () => console.log(`Agentes em ${r.server}/${r.environment}: ${r.access}`));
        return 0;
      }
      case "activity": {
        const r = await c.request<any[]>("activity", { limit: args.flags.limit ? Number(args.flags.limit) : 50 });
        print(json, r, () =>
          r.forEach((a) =>
            console.log(
              `${new Date(a.at).toLocaleTimeString()} ${a.ok ? "ok  " : "ERRO"} ${a.caller.kind}${a.caller.name ? `:${a.caller.name}` : ""} ${a.op} ${a.summary}`
            )
          )
        );
        return 0;
      }
      default:
        console.error(`Comando desconhecido: ${cmd}\n`);
        console.log(HELP);
        return 1;
    }
  } finally {
    if (cmd !== "events") c.close();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => {
      if (code >= 0) process.exitCode = code;
    },
    (e: Error) => {
      const code = e instanceof DaemonError ? e.code : "failed";
      if (process.argv.includes("--json")) {
        const data = e instanceof DaemonError ? e.data : undefined;
        console.log(JSON.stringify({ error: { code, message: e.message, ...(data ? { data } : {}) } }));
      }
      else console.error(`Erro: ${e.message}`);
      process.exitCode = code === "denied" ? 3 : code === "not_connected" ? 4 : code === "needs_password" ? 5 : 1;
    }
  );
}
