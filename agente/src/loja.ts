/**
 * Chama as rotas com login da API da loja em nome do cliente. É por aqui que
 * as ferramentas usam o token, sem que ele vire parâmetro (o modelo veria) ou log.
 *
 * Não repete chamadas sozinha: cada POST /api/checkout cria um pedido novo.
 */
import type { ToolContext } from "@strands-agents/sdk";
import loja from "../../infra/dados/loja.json" with { type: "json" };

const TEMPO_LIMITE_MS = 10_000;

export async function chamarLoja(contexto: ToolContext | undefined, metodo: string, caminho: string, corpo?: unknown) {
  const token = contexto?.invocationState?.token;
  if (typeof token !== "string") throw new Error("Sem login: esta ferramenta só funciona para o cliente logado.");

  const r = await fetch(`${process.env.URL_LOJA ?? loja.url}${caminho}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${token}`, ...(corpo ? { "content-type": "application/json" } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
  });
  const dados = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(dados.erro ?? `A loja respondeu ${r.status}.`);
  return dados;
}
