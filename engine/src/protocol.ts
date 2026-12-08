/**
 * Contrato das requisições TOTVS do advpls.
 * Portado de tds-vscode/src/protocolMessages.ts (Apache-2.0, TOTVS) sem dependência do VS Code:
 * cada função só monta { method, params }, o que torna o contrato testável sem servidor.
 */

export type ServerType = "totvs_server_protheus" | "totvs_server_logix" | "totvs_server_totvstec";

export const ConnType = { DEBUGGER: 3, MONITOR: 13 } as const;

export interface Req {
  method: string;
  params: Record<string, unknown>;
}

export function serverTypeCode(type: ServerType): number {
  return type === "totvs_server_protheus" ? 1 : type === "totvs_server_logix" ? 2 : 3;
}

export interface Ctx {
  /** Token da conexão autenticada. */
  token: string;
  environment: string;
  /** Token de autorização (chave de compilação / RPO token); "" quando não houver. */
  authorizationToken?: string;
}

export const req = {
  validation: (server: string, port: number, serverType: ServerType): Req => ({
    method: "$totvsserver/validation",
    params: { validationInfo: { server, port, serverType } },
  }),

  connect: (o: {
    serverName: string;
    id: string;
    type: ServerType;
    address: string;
    port: number;
    build: string;
    secure: boolean;
    environment: string;
    connType?: number;
  }): Req => ({
    method: "$totvsserver/connect",
    params: {
      connectionInfo: {
        connType: o.connType ?? ConnType.DEBUGGER,
        serverName: o.serverName,
        identification: o.id,
        serverType: serverTypeCode(o.type),
        server: o.address,
        port: o.port,
        build: o.build,
        bSecure: o.secure ? 1 : 0,
        environment: o.environment,
        autoReconnect: true,
      },
    },
  }),

  authentication: (token: string, environment: string, user: string, password: string, encoding = "CP1252"): Req => ({
    method: "$totvsserver/authentication",
    params: { authenticationInfo: { connectionToken: token, environment, user, password, encoding } },
  }),

  reconnect: (token: string, serverName: string, connType: number = ConnType.DEBUGGER): Req => ({
    method: "$totvsserver/reconnect",
    params: { reconnectInfo: { connectionToken: token, serverName, connType } },
  }),

  disconnect: (token: string, serverName: string): Req => ({
    method: "$totvsserver/disconnect",
    params: { disconnectInfo: { connectionToken: token, serverName } },
  }),

  serverInformations: (c: Ctx): Req => ({
    method: "$totvsserver/serverInformations",
    params: { serverInformationsInfo: { connectionToken: c.token } },
  }),

  rpoToken: (c: Ctx, content: string): Req => ({
    method: "$totvsserver/rpoToken",
    params: { rpoToken: { connectionToken: c.token, environment: c.environment, file: "<internal string>", content } },
  }),

  compilation: (
    c: Ctx,
    o: {
      includeUris: string[];
      fileUris: string[];
      recompile?: boolean;
      syntaxOnly?: boolean;
      commitWithErrorOrWarning?: boolean;
      generatePpoFile?: boolean;
      returnPpo?: boolean;
      extensionsAllowed?: string[];
      hasAdvplSource?: boolean;
    }
  ): Req => ({
    method: "$totvsserver/compilation",
    params: {
      compilationInfo: {
        connectionToken: c.token,
        authorizationToken: c.authorizationToken ?? "",
        environment: c.environment,
        includeUris: o.includeUris,
        fileUris: o.fileUris,
        compileOptions: {
          recompile: o.recompile ?? false,
          syntaxOnly: o.syntaxOnly ?? false,
          debugAphInfo: true,
          gradualSending: true,
          generatePpoFile: o.generatePpoFile ?? false,
          showPreCompiler: false,
          priorVelocity: true,
          returnPpo: o.returnPpo ?? false,
          commitWithErrorOrWarning: o.commitWithErrorOrWarning ?? false,
        },
        extensionsAllowed: o.extensionsAllowed,
        includeUrisRequired: o.hasAdvplSource ?? true,
        syntaxOnly: o.syntaxOnly ?? false,
      },
    },
  }),

  rpoInfo: (c: Ctx): Req => ({
    method: "$totvsserver/rpoInfo",
    params: { rpoInfo: { connectionToken: c.token, environment: c.environment } },
  }),

  rpoCheckIntegrity: (c: Ctx): Req => ({
    method: "$totvsserver/rpoCheckIntegrity",
    params: { rpoCheckIntegrityInfo: { connectionToken: c.token, environment: c.environment } },
  }),

  revalidateRpo: (c: Ctx): Req => ({
    method: "$totvsserver/revalidateRpo",
    params: { revalidateRpoInfo: { connectionToken: c.token, environment: c.environment } },
  }),

  defragRpo: (c: Ctx, packPatchInfo: boolean): Req => ({
    method: "$totvsserver/defragRpo",
    params: {
      defragRpoInfo: {
        connectionToken: c.token,
        authorizationToken: c.authorizationToken ?? "",
        environment: c.environment,
        packPatchInfo,
      },
    },
  }),

  deletePrograms: (c: Ctx, programs: string[]): Req => ({
    method: "$totvsserver/deletePrograms",
    params: {
      deleteProgramsInfo: {
        connectionToken: c.token,
        authorizationToken: c.authorizationToken ?? "",
        environment: c.environment,
        programs,
      },
    },
  }),

  patchInfo: (c: Ctx, patchUri: string): Req => ({
    method: "$totvsserver/patchInfo",
    params: {
      patchInfoInfo: {
        connectionToken: c.token,
        authorizationToken: c.authorizationToken ?? "",
        environment: c.environment,
        patchUri,
        isLocal: true,
      },
    },
  }),

  /** `validateOnly` = validação sem aplicar (applyScope "none"). */
  patchApply: (c: Ctx, patchUri: string, o: { validateOnly?: boolean; applyOld?: boolean }): Req => ({
    method: "$totvsserver/patchApply",
    params: {
      patchApplyInfo: {
        connectionToken: c.token,
        authorizationToken: c.authorizationToken ?? "",
        environment: c.environment,
        patchUri,
        isLocal: true,
        isValidOnly: !!o.validateOnly,
        applyScope: o.validateOnly ? "none" : o.applyOld ? "all" : "only_new",
      },
    },
  }),

  patchGenerate: (
    c: Ctx,
    o: { patchDest: string; patchType: number; name: string; files: string[]; patchMaster?: string }
  ): Req => ({
    method: "$totvsserver/patchGenerate",
    params: {
      patchGenerateInfo: {
        connectionToken: c.token,
        authorizationToken: c.authorizationToken ?? "",
        environment: c.environment,
        patchMaster: o.patchMaster ?? "",
        patchDest: o.patchDest,
        isLocal: true,
        patchType: o.patchType,
        name: o.name,
        patchFiles: o.files,
      },
    },
  }),

  inspectorObjects: (c: Ctx, includeTres: boolean): Req => ({
    method: "$totvsserver/inspectorObjects",
    params: { inspectorObjectsInfo: { connectionToken: c.token, environment: c.environment, includeTres } },
  }),

  inspectorFunctions: (c: Ctx): Req => ({
    method: "$totvsserver/inspectorFunctions",
    params: { inspectorFunctionsInfo: { connectionToken: c.token, environment: c.environment } },
  }),

  monitorGetUsers: (c: Ctx): Req => ({
    method: "$totvsmonitor/getUsers",
    params: { getUsersInfo: { connectionToken: c.token } },
  }),

  /** Resposta `status: false` = novas conexões bloqueadas. */
  monitorGetConnectionStatus: (c: Ctx): Req => ({
    method: "$totvsmonitor/getConnectionStatus",
    params: { getConnectionStatusInfo: { connectionToken: c.token } },
  }),

  monitorSetConnectionStatus: (c: Ctx, lock: boolean): Req => ({
    method: "$totvsmonitor/setConnectionStatus",
    params: { setConnectionStatusInfo: { connectionToken: c.token, status: !lock } },
  }),

  monitorSendMessage: (c: Ctx, u: MonitorTarget, message: string): Req => ({
    method: "$totvsmonitor/sendUserMessage",
    params: {
      sendUserMessageInfo: {
        connectionToken: c.token,
        userName: u.username,
        computerName: u.computerName,
        threadId: u.threadId,
        server: u.server,
        environment: u.environment,
        message,
      },
    },
  }),

  /** Derruba na hora. */
  monitorKillUser: (c: Ctx, u: MonitorTarget): Req => ({
    method: "$totvsmonitor/killUser",
    params: { killUserInfo: { connectionToken: c.token, userName: u.username, computerName: u.computerName, threadId: u.threadId, serverName: u.server } },
  }),

  /** Pede ao programa para encerrar (o "desconectar" sem "derrubar agora" do TDS). */
  monitorAppKillUser: (c: Ctx, u: MonitorTarget): Req => ({
    method: "$totvsmonitor/appKillUser",
    params: { appKillUserInfo: { connectionToken: c.token, userName: u.username, computerName: u.computerName, threadId: u.threadId, serverName: u.server } },
  }),

  stopServer: (c: Ctx): Req => ({
    method: "$totvsserver/stopServer",
    params: { stopServerInfo: { connectionToken: c.token } },
  }),
};

/** Uma conexão do monitor, como `getUsers` devolve (os campos que o TDS-VSCode usa para mirar). */
export interface MonitorTarget {
  username: string;
  computerName: string;
  threadId: number;
  server: string;
  environment: string;
}

// ---------- parsers de resposta (mesmas regras do TDS-VSCode) ----------

export interface ObjectData {
  source: string;
  date: string;
  rpoStatus: string;
  sourceStatus: string;
}

export function parseInspectorObjects(lines: string[]): ObjectData[] {
  const re = /(.*)\s\((.*)\)\s(.)(.)/i;
  return lines.map((line) => {
    const g = re.exec(line);
    return g
      ? { source: g[1], date: g[2], sourceStatus: g[3], rpoStatus: g[4] }
      : { source: line, date: "", sourceStatus: "", rpoStatus: "" };
  });
}

export interface FunctionData {
  function: string;
  source: string;
  line: number;
  rpoStatus: string;
  sourceStatus: string;
}

export function parseInspectorFunctions(lines: string[], onlyPublic: boolean): FunctionData[] {
  const re = /(#NONE#)?(.*)(#NONE#)?\s\((.*):(\d+)\)\s?(.)(.)/i;
  return lines
    .filter((l) => !(onlyPublic && l.startsWith("#NONE")))
    .map((line) => {
      const g = re.exec(line);
      return g
        ? {
            function: g[1] ? "#" + g[2].substring(0, g[2].indexOf("#")) : g[2],
            source: g[4],
            line: Number.parseInt(g[5], 10),
            sourceStatus: g[6],
            rpoStatus: g[7],
          }
        : { function: line, source: "", line: 0, sourceStatus: "", rpoStatus: "" };
    });
}

/** Código de retorno do advpls para token de autorização expirado. */
export const AUTHORIZATION_TOKEN_EXPIRED = 40840;
