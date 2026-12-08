#!/usr/bin/env node
// Põe o `tdso` deste repositório no PATH, sem sudo e sem mudar a configuração do npm.
//   node scripts/dev-install.mjs            instala (npm link se a pasta global do npm aceitar; senão ~/.local/bin)
//   node scripts/dev-install.mjs --remove   desfaz o link em ~/.local/bin
import { execSync } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "engine", "dist", "cli.js");
const localBin = join(homedir(), ".local", "bin");
const localLink = join(localBin, "tdso");

const isLink = (p) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};
const writable = (d) => {
  try {
    accessSync(d, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};
/** Só mexe em links que apontam para o cli.js de algum clone do tds-orca. */
const ours = (p) => isLink(p) && /engine[\\/]dist[\\/]cli\.js$/.test(readlinkSync(p));

if (process.argv.includes("--remove")) {
  if (ours(localLink)) {
    unlinkSync(localLink);
    console.log(`Removido ${localLink}.`);
  } else console.log(`Nada a remover em ${localLink}.`);
  process.exit(0);
}

if (!existsSync(cli)) {
  console.error("engine/dist/cli.js não existe. Rode antes: npm run build");
  process.exit(1);
}
if (process.platform !== "win32") chmodSync(cli, 0o755);

const prefix = execSync("npm config get prefix", { encoding: "utf8" }).trim();
const npmBin = process.platform === "win32" ? prefix : join(prefix, "bin");
const npmLib = process.platform === "win32" ? join(prefix, "node_modules") : join(prefix, "lib", "node_modules");

let bin;
if (writable(npmBin) && writable(npmLib)) {
  execSync("npm link -w engine", { cwd: root, stdio: "inherit" });
  bin = npmBin;
} else if (process.platform === "win32") {
  console.error(`A pasta global do npm (${prefix}) não aceita escrita. Abra o terminal como administrador e rode: npm link -w engine`);
  process.exit(1);
} else {
  mkdirSync(localBin, { recursive: true });
  if (existsSync(localLink) || isLink(localLink)) {
    if (!ours(localLink)) {
      console.error(`Já existe ${localLink} e não é deste projeto. Remova ou renomeie e rode de novo.`);
      process.exit(1);
    }
    unlinkSync(localLink);
  }
  symlinkSync(cli, localLink);
  bin = localBin;
  console.log(`tdso → ${cli}\n(link em ${localLink}; a pasta global do npm, ${prefix}, exige root)`);
}

const onPath = (process.env.PATH ?? "").split(delimiter).some((d) => resolve(d) === resolve(bin));
console.log(
  onPath
    ? `\nPronto: "tdso" disponível. Próximo passo: orca plugin dev load ./orca-plugin`
    : `\n${bin} não está no PATH. Acrescente ao ~/.profile:\n  export PATH="${bin}:$PATH"\ne reabra o terminal e o ORCA (o ORCA também precisa achar o tdso).`
);
