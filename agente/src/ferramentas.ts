/**
 * Ferramentas do agente de compras. Cada uma chama uma API da loja que já está
 * no ar (Desafios 1 e 2): o agente não tem banco próprio nem acesso direto às
 * tabelas. As rotas com login (sacola, checkout, pedidos) entram nas próximas
 * etapas, usando o token do próprio cliente.
 */
import { tool } from "@strands-agents/sdk";
import { z } from "zod";
import loja from "../../infra/dados/loja.json" with { type: "json" };

export const URL_LOJA = process.env.URL_LOJA ?? loja.url;

interface Produto {
  id: string;
  nome: string;
  preco: number;
  categoria: string;
  tamanhos: string[];
  descricao: string;
  atributos?: Record<string, string>;
}

let catalogo: { produtos: Map<string, Produto>; expiraEm: number } | null = null;

/** Catálogo da loja (GET /api/products), guardado 60 s em memória. */
export async function lerCatalogo(): Promise<Map<string, Produto>> {
  if (catalogo && Date.now() < catalogo.expiraEm) return catalogo.produtos;
  const resposta = await fetch(`${URL_LOJA}/api/products`);
  if (!resposta.ok) throw new Error(`catálogo respondeu ${resposta.status}`);
  const lista = (await resposta.json()) as Produto[];
  catalogo = { produtos: new Map(lista.map((p) => [p.id, p])), expiraEm: Date.now() + 60_000 };
  return catalogo.produtos;
}

const resumo = (p: Produto) => ({
  id: p.id,
  nome: p.nome,
  preco: p.preco,
  categoria: p.categoria,
  tamanhos: p.tamanhos,
  link: `${URL_LOJA}/produto/${p.id}.html`,
  ficha: p.atributos ?? {},
});

export const buscarProdutos = tool({
  name: "buscar_produtos",
  description:
    "Busca pijamas no catálogo da Pijamoon pelo que o cliente descreve, com as palavras dele (ex.: 'algo fresquinho pro verão', 'pijama de calça com flores'). Usa a busca semântica da loja. Devolve até 4 produtos com id, nome, preço, tamanhos, link e ficha técnica, ou uma lista vazia se nada atende.",
  inputSchema: z.object({
    pedido: z.string().min(2).max(100).describe("O que o cliente procura, em português, com as palavras dele."),
  }),
  callback: async ({ pedido }) => {
    const resposta = await fetch(`${URL_LOJA}/api/products/search?q=${encodeURIComponent(pedido)}`);
    if (!resposta.ok) return { erro: `A busca respondeu ${resposta.status}. Tente de novo.` };
    const { resultados = [] } = (await resposta.json()) as { resultados?: { id: string }[] };
    const produtos = await lerCatalogo();
    return { produtos: resultados.map((r) => produtos.get(r.id)).filter((p): p is Produto => !!p).map(resumo) };
  },
});

export const detalhesDoProduto = tool({
  name: "detalhes_do_produto",
  description: "Devolve os dados completos de um pijama do catálogo pelo id (nome, preço, tamanhos, descrição, ficha técnica e link).",
  inputSchema: z.object({ id: z.string().describe("O id do produto, como 'pijama-margaridas-da-noite'.") }),
  callback: async ({ id }) => {
    const p = (await lerCatalogo()).get(id);
    return p ? { ...resumo(p), descricao: p.descricao } : { erro: `Não existe produto com o id "${id}" na loja.` };
  },
});
