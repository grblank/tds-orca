import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { parseAppserverIni } from "../appserver-ini";
import { ServerStore, suggestIncludes, type Inventory } from "../servers";

const SECRET = "segredo-do-tds-nao-pode-vazar";

/** Mesmo formato do ~/.totvsls/servers.json do TDS-VSCode (endereços e tokens fictícios). */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "tdso-cfg-"));
  const incA = join(dir, "inc", "protheus");
  const incB = join(dir, "inc", "custom");
  mkdirSync(incA, { recursive: true });
  mkdirSync(incB, { recursive: true });
  const conf = (o: Record<string, unknown>) => ({
    type: "totvs_server_protheus",
    buildVersion: "7.00.240223P",
    secure: true,
    username: "admin",
    informations: { permissions: [] },
    ...o,
  });
  const tds = join(dir, "servers.json");
  writeFileSync(
    tds,
    JSON.stringify({
      version: "0.2.2",
      includes: [""],
      configurations: [
        conf({ id: "srv-prod", name: "Producao", address: "erp.example.com", port: 1243, includes: [incA, incB], environments: ["atualizacao", "pessoal"], environment: "atualizacao", token: `${SECRET}-1` }),
        conf({ id: "srv-prodip", name: "Prod IP", address: "10.0.0.10", port: 1243, includes: [incB, incA, incA], environments: ["atualizacao"], environment: "atualizacao", token: `${SECRET}-2` }),
        conf({ id: "srv-hml", name: "homolog", group: "ERP", address: "hml.example.com", port: 1255, includes: [incB], environments: ["atualizacao", "teste"], environment: "atualizacao" }),
      ],
      savedTokens: [
        ["srv-prod:atualizacao", { id: "srv-prod", token: `${SECRET}-3` }],
        ["srv-hml:teste", { id: "srv-hml", token: `${SECRET}-4` }],
      ],
    })
  );
  process.env.TDSO_HOME = join(dir, "home");
  process.env.TDSO_TDS_SERVERS = tds;
  const hash = () => createHash("sha256").update(readFileSync(tds)).digest("hex");
  return { dir, tds, incA, incB, before: hash(), hash };
}

const env = (inv: Inventory, server: string, name: string) =>
  inv.servers.find((s) => s.name === server)!.environments.find((e) => e.name === name)!;

test("importa o TDS-VSCode como está: grupos, usuário, login salvo, sem expor tokens", () => {
  const f = fixture();
  const store = new ServerStore();
  const inv = store.inventory();
  assert.deepEqual(inv.servers.map((s) => s.name).sort(), ["Prod IP", "Producao", "homolog"]);
  assert.ok(inv.servers.every((s) => s.origin === "tds"));
  assert.equal(inv.servers.find((s) => s.name === "homolog")!.group, "ERP");
  assert.deepEqual(inv.servers.find((s) => s.name === "Prod IP")!.includes, [f.incB, f.incA], "include repetido some");
  assert.equal(env(inv, "Producao", "atualizacao").lastUser, "admin");
  assert.equal(env(inv, "Producao", "atualizacao").savedLogin, true);
  assert.equal(env(inv, "Prod IP", "atualizacao").savedLogin, true, "token do próprio cadastro também vale");
  assert.equal(env(inv, "homolog", "teste").savedLogin, true);
  assert.equal(env(inv, "homolog", "atualizacao").savedLogin, false);
  assert.ok(!JSON.stringify(inv).includes(SECRET), "inventário nunca leva token");

  // Sem tipo: tudo só leitura para agentes, com sugestão pelo nome.
  for (const s of inv.servers) for (const e of s.environments) assert.equal(e.agentAccess, "read");
  assert.equal(env(inv, "Producao", "pessoal").suggestedTier, "production");
  assert.equal(env(inv, "homolog", "teste").suggestedTier, "homolog");
  assert.ok(inv.warnings.some((w) => w.kind === "unclassified"));

  const dup = inv.warnings.find((w) => w.kind === "duplicate");
  assert.ok(dup, "Producao e Prod IP parecem o mesmo AppServer");
  assert.deepEqual([...dup.servers].sort(), ["srv-prod", "srv-prodip"]);
  assert.ok(inv.warnings.some((w) => w.kind === "includes-differ" && w.servers[0] === "srv-hml"));
  assert.equal(f.hash(), f.before, "arquivo do TDS-VSCode intocado");
});

test("cadastros ligados dividem o tipo, e vale o mais restrito", () => {
  const f = fixture();
  const store = new ServerStore();
  store.link("srv-prodip", "srv-prod");
  let inv = store.inventory();
  assert.ok(!inv.warnings.some((w) => w.kind === "duplicate"));
  store.setTier("srv-prod", "atualizacao", "production");
  inv = store.inventory();
  assert.equal(env(inv, "Prod IP", "atualizacao").tier, "production");
  assert.equal(env(inv, "Prod IP", "atualizacao").tierSource, "linked");
  // Marcar o alias como desenvolvimento não afrouxa: é o mesmo servidor.
  store.setTier("srv-prodip", "atualizacao", "development");
  inv = store.inventory();
  assert.equal(env(inv, "Prod IP", "atualizacao").tier, "production");
  assert.equal(env(inv, "Prod IP", "atualizacao").agentAccess, "read");

  store.setTier("srv-hml", "teste", "homolog");
  assert.equal(env(store.inventory(), "homolog", "teste").agentAccess, "compile");
  store.unlink("srv-prodip");
  assert.equal(env(store.inventory(), "Prod IP", "atualizacao").tier, "development");
  assert.equal(f.hash(), f.before);
});

test("tds-orca.yaml: aperta na hora, afrouxar espera uma pessoa aceitar", () => {
  const f = fixture();
  const repo = join(f.dir, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, "include"));
  mkdirSync(join(repo, "src", "fin"), { recursive: true });
  const write = (teste: string) =>
    writeFileSync(
      join(repo, "tds-orca.yaml"),
      YAML.stringify({
        version: 1,
        servers: [
          { id: "srv-hml", name: "homolog", address: "hml.example.com", port: 1255, includes: ["./include"], environments: { atualizacao: "production", teste } },
        ],
      })
    );
  write("development");
  const store = new ServerStore();
  const cwd = join(repo, "src", "fin");
  let inv = store.inventory(cwd);
  assert.equal(inv.projectFile, join(repo, "tds-orca.yaml"));
  assert.deepEqual(inv.servers.find((s) => s.id === "srv-hml")!.includes, [join(repo, "include")]);
  assert.equal(env(inv, "homolog", "atualizacao").tier, "production");
  assert.equal(env(inv, "homolog", "atualizacao").tierSource, "project");
  assert.equal(env(inv, "homolog", "teste").tier, null, "desenvolvimento vindo do arquivo ainda não vale");
  assert.equal(env(inv, "homolog", "teste").pendingTier, "development");
  assert.equal(env(inv, "homolog", "teste").agentAccess, "read");
  assert.ok(inv.warnings.some((w) => w.kind === "project-pending"));

  assert.equal(store.acceptProject(cwd), 2);
  inv = store.inventory(cwd);
  assert.equal(env(inv, "homolog", "teste").tier, "development");
  assert.equal(env(inv, "homolog", "teste").agentAccess, "compile");
  assert.ok(!inv.warnings.some((w) => w.kind === "project-pending"));

  write("homolog"); // apertou: vale sem perguntar
  assert.equal(env(store.inventory(cwd), "homolog", "teste").tier, "homolog");
  write("development"); // voltou ao que já foi aceito
  assert.equal(env(store.inventory(cwd), "homolog", "teste").tier, "development");
  // Fora do repositório o arquivo não vale, mas o que a pessoa aceitou continua valendo.
  assert.equal(env(store.inventory(f.dir), "homolog", "teste").tier, "development");
  assert.equal(env(store.inventory(f.dir), "homolog", "teste").tierSource, "project");
  assert.equal(f.hash(), f.before);
});

test("compartilhar grava o tds-orca.yaml sem usuários nem tokens, e quem clona recebe tudo", () => {
  const f = fixture();
  const repo = join(f.dir, "fontes");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const store = new ServerStore();
  store.setTier("srv-prod", "atualizacao", "production");
  store.setTier("srv-prod", "pessoal", "development");
  store.setTier("srv-hml", "teste", "homolog");
  store.link("srv-prodip", "srv-prod");
  const r = store.exportProject(repo);
  assert.equal(r.created, true);
  assert.equal(r.servers, 3);
  const text = readFileSync(r.file, "utf8");
  assert.ok(!text.includes(SECRET));
  assert.ok(!/admin/.test(text), "usuário não vai para o arquivo da equipe");
  const doc = YAML.parse(text);
  const prod = doc.servers.find((s: { id: string }) => s.id === "srv-prod");
  assert.deepEqual(prod.environments, { atualizacao: "production", pessoal: "development" });
  assert.equal(doc.servers.find((s: { id: string }) => s.id === "srv-prodip").sameAs, "srv-prod");

  // Outra pessoa, sem TDS-VSCode, clona o repositório.
  process.env.TDSO_HOME = join(f.dir, "colega");
  process.env.TDSO_TDS_SERVERS = join(f.dir, "nao-existe.json");
  const colega = new ServerStore();
  let inv = colega.inventory(repo);
  assert.equal(inv.servers.length, 3);
  assert.ok(inv.servers.every((s) => s.origin === "project"));
  assert.equal(env(inv, "Producao", "atualizacao").tier, "production");
  assert.equal(env(inv, "Prod IP", "atualizacao").tier, "production", "sameAs liga os cadastros");
  assert.equal(env(inv, "Producao", "pessoal").pendingTier, "development");
  assert.equal(env(inv, "Producao", "atualizacao").savedLogin, false);
  colega.acceptProject(repo);
  inv = colega.inventory(repo);
  assert.equal(env(inv, "homolog", "teste").agentAccess, "compile");

  // Atualizar preserva comentários do arquivo.
  writeFileSync(r.file, `# comentário da equipe\n${readFileSync(r.file, "utf8")}`);
  process.env.TDSO_HOME = join(f.dir, "home");
  process.env.TDSO_TDS_SERVERS = f.tds;
  assert.equal(store.exportProject(repo).created, false);
  assert.match(readFileSync(r.file, "utf8"), /comentário da equipe/);
  assert.equal(f.hash(), f.before);
});

test("cadastro próprio, ambientes extras e ocultos sem tocar no TDS-VSCode", () => {
  const f = fixture();
  const store = new ServerStore();
  const s = store.add({ name: "Dev local", type: "totvs_server_protheus", address: "localhost", port: 1234, buildVersion: "7.00.240223P", secure: false, includes: [f.incA, f.incA], environments: [] });
  assert.deepEqual(store.find("dev local")!.includes, [f.incA]);
  assert.throws(() => store.add({ name: "producao", type: "totvs_server_protheus", address: "x", port: 1, buildVersion: "", secure: false, includes: [], environments: [] }));
  store.addEnvironment(s.id, "p12");
  store.addEnvironment("srv-hml", "compila");
  store.removeEnvironment("srv-prod", "pessoal");
  store.update("srv-hml", { group: "ERP/Homolog" });
  const inv = store.inventory();
  assert.deepEqual(inv.servers.find((x) => x.id === s.id)!.environments.map((e) => e.name), ["p12"]);
  assert.ok(inv.servers.find((x) => x.id === "srv-hml")!.environments.some((e) => e.name === "compila"));
  assert.ok(!inv.servers.find((x) => x.id === "srv-prod")!.environments.some((e) => e.name === "pessoal"));
  assert.equal(inv.servers.find((x) => x.id === "srv-hml")!.group, "ERP/Homolog");
  assert.throws(() => store.update("srv-hml", { port: 1 }), /não mudam/);
  assert.equal(store.remove("srv-prodip"), "hidden");
  assert.equal(store.remove(s.id), "removed");
  assert.equal(store.inventory().servers.length, 2);
  store.dismiss(store.inventory().warnings.find((w) => w.kind === "includes-differ")?.id ?? "x");
  assert.equal(f.hash(), f.before);
});

test("sugere includes: as de outros servidores primeiro, depois pastas do repositório com .ch", () => {
  const f = fixture();
  const repo = join(f.dir, "fontes");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, "lib", "include"), { recursive: true });
  writeFileSync(join(repo, "lib", "include", "empresa.ch"), "#define X 1\r\n");
  const list = suggestIncludes(new ServerStore().inventory(repo));
  assert.deepEqual(list.slice(0, 2).map((x) => x.path).sort(), [f.incA, f.incB].sort());
  assert.match(list[0].reason, /usada por/);
  assert.equal(list[2].path, join(repo, "lib", "include"));
});

test("appserver.ini: ambientes, porta e serviços", () => {
  const ini = parseAppserverIni(
    [
      "[General]",
      "MaxStringSize=10",
      "[P12_PRODUCAO]",
      "SourcePath=D:\\TOTVS\\apo\\prod",
      "RootPath=D:\\TOTVS\\protheus_data",
      "DBAlias=P12",
      "[teste]",
      "sourcepath=D:\\TOTVS\\apo\\teste",
      "; comentário",
      "[Drivers]",
      "Active=TCP",
      "[TCP]",
      "TYPE=TCPIP",
      "Port=1243",
      "[HTTPREST]",
      "Port=8080",
    ].join("\r\n")
  );
  assert.deepEqual(ini.environments.map((e) => e.name), ["P12_PRODUCAO", "teste"]);
  assert.equal(ini.environments[0].dbAlias, "P12");
  assert.equal(ini.tcpPort, 1243);
  assert.deepEqual(ini.services, ["HTTPREST"]);
});
