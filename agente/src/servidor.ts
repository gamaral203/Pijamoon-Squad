/**
 * O contrato HTTP do AgentCore Runtime:
 *   GET  /ping         → o Runtime confere se o agente está de pé
 *   POST /invocations  → uma mensagem do cliente
 *
 * O Runtime já conferiu o token (assinatura, emissor, app client e validade)
 * antes de a requisição chegar aqui. Este código só o guarda para as
 * ferramentas: o token não vai para o modelo nem para os logs.
 */
import http from "node:http";
import { lerEntrada, RESPOSTA_ERRO, TAMANHO_MAXIMO_MENSAGEM } from "../../backend/assistente/comum.mjs";
import { conversar } from "./agente.js";

const TAMANHO_MAXIMO_CORPO = 64 * 1024;
const inicio = Math.floor(Date.now() / 1000);

async function lerCorpo(req: http.IncomingMessage): Promise<string | null> {
  const partes: Buffer[] = [];
  let tamanho = 0;
  for await (const parte of req) {
    tamanho += parte.length;
    if (tamanho > TAMANHO_MAXIMO_CORPO) return null;
    partes.push(parte);
  }
  return Buffer.concat(partes).toString("utf8");
}

export function criarServidor() {
  return http.createServer(async (req, res) => {
    const responder = (status: number, corpo: unknown) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(corpo));
    };

    if (req.method === "GET" && req.url === "/ping") return responder(200, { status: "Healthy", time_of_last_update: inicio });
    if (req.method !== "POST" || req.url !== "/invocations") return responder(404, { erro: "Rota inexistente." });

    try {
      const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
      if (!token) return responder(401, { erro: "Entre na sua conta para conversar." });

      const entrada = lerEntrada(await lerCorpo(req));
      if (!entrada) return responder(400, { erro: `Mande uma mensagem de 1 a ${TAMANHO_MAXIMO_MENSAGEM} caracteres.` });

      return responder(200, await conversar(entrada, token));
    } catch (e) {
      const erro = e as Error;
      console.error(`Agente falhou: ${erro.name}: ${erro.message}`);
      return responder(500, { erro: RESPOSTA_ERRO });
    }
  });
}
