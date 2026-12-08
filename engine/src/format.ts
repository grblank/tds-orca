import type { Inventory } from "./servers";

export const TIER_SHORT: Record<string, string> = { production: "produção", homolog: "homologação", development: "desenvolvimento" };

const ORIGIN: Record<string, string> = { tds: "TDS-VSCode", project: "projeto", tdso: "tds-orca" };

/** Árvore de servidores como texto (CLI e MCP). Nunca inclui tokens: o inventário não os tem. */
export function inventoryLines(inv: Inventory): string[] {
  const out: string[] = [];
  if (!inv.servers.length) return ["Nenhum servidor. Cadastre com: tdso server add <nome> <endereço> <porta>"];
  if (inv.projectFile) out.push(`Projeto: ${inv.projectFile}`, "");
  let group: string | undefined = "\0";
  for (const s of inv.servers) {
    if (s.group !== group) {
      group = s.group;
      if (group) out.push(`${group}/`);
    }
    const pad = s.group ? "  " : "";
    const link = s.linkedWith.length
      ? `  = ${s.linkedWith.map((id) => inv.servers.find((x) => x.id === id)?.name ?? id).join(", ")}`
      : "";
    out.push(`${pad}${s.name}  ${s.address}:${s.port}  build ${s.buildVersion || "?"}  [${ORIGIN[s.origin]}]${s.monitorOnly ? "  só monitorar" : ""}${link}`);
    if (!s.environments.length) out.push(`${pad}    (sem ambientes: adicione com tdso env add "${s.name}" <ambiente>)`);
    for (const e of s.environments) {
      const tier = e.tier
        ? TIER_SHORT[e.tier]
        : `sem tipo${e.suggestedTier ? ` (sugestão: ${TIER_SHORT[e.suggestedTier]})` : ""}`;
      const extra = [
        e.lastUser && `usuário ${e.lastUser}`,
        e.savedLogin && "login salvo",
        e.pendingTier && `projeto propõe ${TIER_SHORT[e.pendingTier]}`,
      ]
        .filter(Boolean)
        .join(", ");
      out.push(`${pad}    ${e.name.padEnd(18)} ${tier.padEnd(16)} agentes: ${e.agentAccess}${extra ? `  · ${extra}` : ""}`);
    }
  }
  if (inv.warnings.length) {
    out.push("", "Avisos");
    for (const w of inv.warnings) out.push(`  ! ${w.message}`);
  }
  return out;
}
