/**
 * Helper HTTP autenticado para chamar as rotas privadas da API da loja
 * (sacola, checkout e pedidos) em nome do cliente logado.
 *
 * O ID token do Cognito vem de `contexto.invocationState.token`, nunca do
 * `inputSchema` ou do prompt do modelo, e nunca vai para os logs.
 *
 * Sem retry automático: repetir chamadas de escrita (ex.: POST /api/checkout)
 * poderia criar pedidos duplicados.
 */
import type { ToolContext } from "@strands-agents/sdk";
import loja from "../../infra/dados/loja.json" with { type: "json" };

export const TEMPO_LIMITE_MS = 10_000;

/** URL base da loja, lida em tempo de execução para facilitar testes locais. */
export const urlLoja = (): string => (process.env.URL_LOJA ?? loja.url).replace(/\/+$/, "");

export class ErroLoja extends Error {
  readonly status: number;
  readonly dados: unknown;

  constructor(mensagem: string, status: number, dados: unknown = {}) {
    super(mensagem);
    this.name = "ErroLoja";
    this.status = status;
    this.dados = dados;
  }
}

export interface RespostaLoja<T = unknown> {
  status: number;
  dados: T;
}

function extrairMensagemErro(dados: unknown, status: number): string {
  if (dados && typeof dados === "object") {
    const corpo = dados as { erro?: unknown; detalhes?: unknown };
    if (typeof corpo.erro === "string" && corpo.erro.trim()) {
      if (Array.isArray(corpo.detalhes) && corpo.detalhes.length > 0) {
        const detalhes = corpo.detalhes.filter((d): d is string => typeof d === "string" && d.trim().length > 0);
        if (detalhes.length > 0) return `${corpo.erro} ${detalhes.join(" ")}`;
      }
      return corpo.erro;
    }
  }
  return `A loja respondeu ${status}.`;
}

/**
 * Executa uma chamada autenticada à API da loja devolvendo status HTTP e JSON.
 */
export async function chamarLojaComStatus<T = unknown>(
  contexto: ToolContext | undefined,
  metodo: string,
  caminho: string,
  corpo?: unknown,
): Promise<RespostaLoja<T>> {
  const token = contexto?.invocationState?.token;
  if (typeof token !== "string" || !token.trim()) {
    throw new ErroLoja("Sem login: esta ferramenta só funciona para o cliente logado.", 401);
  }

  let resposta: Response;
  try {
    resposta = await fetch(`${urlLoja()}${caminho}`, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(corpo !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
  } catch (erro) {
    if (erro instanceof Error && (erro.name === "TimeoutError" || erro.name === "AbortError")) {
      throw new ErroLoja("A loja demorou demais para responder. Tente novamente em instantes.", 504);
    }
    throw erro;
  }

  const dados = (await resposta.json().catch(() => ({}))) as T;
  if (!resposta.ok) {
    throw new ErroLoja(extrairMensagemErro(dados, resposta.status), resposta.status, dados);
  }
  return { status: resposta.status, dados };
}

/**
 * Chama uma rota autenticada da API da loja em nome do cliente logado.
 */
export async function chamarLoja<T = unknown>(
  contexto: ToolContext | undefined,
  metodo: string,
  caminho: string,
  corpo?: unknown,
): Promise<T> {
  const { dados } = await chamarLojaComStatus<T>(contexto, metodo, caminho, corpo);
  return dados;
}
