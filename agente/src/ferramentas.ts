/**
 * Ferramentas do agente de compras. Cada uma chama uma API da loja que já está
 * no ar (Desafios 1 e 2): o agente não tem banco próprio nem acesso direto às
 * tabelas. As rotas com login (sacola, checkout, pedidos) usam o token do
 * próprio cliente, pelo chamarLoja: ver_sacola é o modelo.
 *
 * Token e id do cliente nunca entram no inputSchema: quem preenche esses campos
 * é o modelo. Ferramenta nova entra na lista "ferramentas", no fim do arquivo.
 */
import { tool } from "@strands-agents/sdk";
import { z } from "zod";
import loja from "../../infra/dados/loja.json" with { type: "json" };
import { chamarLoja, chamarLojaComStatus, ErroLoja, TEMPO_LIMITE_MS, urlLoja } from "./loja.js";

export const URL_LOJA = process.env.URL_LOJA ?? loja.url;

export const LIMITES_SACOLA = { itens: 20, unidadesPorItem: 10 };

const UUID_PEDIDO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Produto {
  id: string;
  nome: string;
  preco: number;
  categoria: string;
  tamanhos: string[];
  descricao: string;
  imagem?: string;
  atributos?: Record<string, string>;
}

interface ItemSacolaApi {
  produtoId: string;
  tamanho: string;
  quantidade: number;
}

interface SacolaApi {
  itens: ItemSacolaApi[];
  atualizadoEm?: string | null;
}

interface RespostaCheckoutApi {
  pedidoId: string;
  status: string;
  total: number;
}

interface PedidoApi {
  pedidoId: string;
  status: string;
  total: number;
  pagamento: string;
  criadoEm?: string;
  processadoEm?: string;
  itens?: unknown[];
  entrega?: Record<string, string>;
  [chave: string]: unknown;
}

let catalogo: { url: string; produtos: Map<string, Produto>; expiraEm: number } | null = null;

/** Limpa o cache em memória do catálogo (útil em testes). */
export function limparCacheCatalogo(): void {
  catalogo = null;
}

/** Catálogo da loja (GET /api/products), guardado 60 s em memória. */
export async function lerCatalogo(): Promise<Map<string, Produto>> {
  const base = urlLoja();
  if (catalogo && catalogo.url === base && Date.now() < catalogo.expiraEm) return catalogo.produtos;
  const resposta = await fetch(`${base}/api/products`, { signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
  if (!resposta.ok) throw new Error(`catálogo respondeu ${resposta.status}`);
  const lista = (await resposta.json()) as Produto[];
  catalogo = { url: base, produtos: new Map(lista.map((p) => [p.id, p])), expiraEm: Date.now() + 60_000 };
  return catalogo.produtos;
}

const arredondar = (valor: number): number => Math.round(valor * 100) / 100;

const urlImagem = (imagem?: string): string | null => {
  if (!imagem) return null;
  if (/^https?:\/\//i.test(imagem)) return imagem;
  return `${urlLoja()}/${imagem.replace(/^\/+/, "")}`;
};

const tamanhosDoProduto = (p: Produto): string[] => (p.tamanhos?.length ? p.tamanhos : ["único"]);

function resolverTamanho(p: Produto, tamanho: string): string | null {
  const limpo = tamanho.trim();
  return tamanhosDoProduto(p).find((t) => t.toLowerCase() === limpo.toLowerCase()) ?? null;
}

const mesmoItem = (item: ItemSacolaApi, produtoId: string, tamanho: string): boolean =>
  item.produtoId === produtoId && item.tamanho.toLowerCase() === tamanho.trim().toLowerCase();

function enriquecerSacola(sacola: SacolaApi, produtos: Map<string, Produto>) {
  const itens = (sacola.itens ?? []).map((item) => {
    const produto = produtos.get(item.produtoId);
    const preco = produto?.preco ?? 0;
    const subtotal = arredondar(preco * item.quantidade);
    return {
      produtoId: item.produtoId,
      nome: produto?.nome ?? item.produtoId,
      tamanho: item.tamanho,
      quantidade: item.quantidade,
      preco,
      imagem: urlImagem(produto?.imagem),
      subtotal,
    };
  });
  const total = arredondar(itens.reduce((soma, item) => soma + item.subtotal, 0));
  return {
    itens,
    total,
    atualizadoEm: sacola.atualizadoEm ?? null,
  };
}

const resumo = (p: Produto) => ({
  id: p.id,
  nome: p.nome,
  preco: p.preco,
  categoria: p.categoria,
  tamanhos: p.tamanhos,
  imagem: urlImagem(p.imagem),
  link: `${urlLoja()}/produto/${p.id}.html`,
  ficha: p.atributos ?? {},
});

/* ------------------------------------------------------------------ */
/* Catálogo, busca e políticas (rotas públicas / base de conhecimento) */
/* ------------------------------------------------------------------ */

export const buscarProdutos = tool({
  name: "buscar_produtos",
  description:
    "Busca pijamas no catálogo da Pijamoon pelo que o cliente descreve, com as palavras dele (ex.: 'algo fresquinho pro verão', 'pijama de calça com flores'). Usa a busca semântica da loja. Devolve até 4 produtos com id, nome, preço, tamanhos, imagem, link e ficha técnica, ou uma lista vazia se nada atende.",
  inputSchema: z.object({
    pedido: z.string().min(2).max(100).describe("O que o cliente procura, em português, com as palavras dele."),
  }),
  callback: async ({ pedido }) => {
    const resposta = await fetch(`${urlLoja()}/api/products/search?q=${encodeURIComponent(pedido)}`, {
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    if (!resposta.ok) return { erro: `A busca respondeu ${resposta.status}. Tente de novo.` };
    const { resultados = [] } = (await resposta.json()) as { resultados?: { id: string }[] };
    const produtos = await lerCatalogo();
    return { produtos: resultados.map((r) => produtos.get(r.id)).filter((p): p is Produto => !!p).map(resumo) };
  },
});

export const detalhesDoProduto = tool({
  name: "detalhes_do_produto",
  description: "Devolve os dados completos de um pijama do catálogo pelo id (nome, preço, tamanhos, imagem, descrição, ficha técnica e link).",
  inputSchema: z.object({ id: z.string().describe("O id do produto, como 'pijama-margaridas-da-noite'.") }),
  callback: async ({ id }) => {
    const p = (await lerCatalogo()).get(id);
    return p ? { ...resumo(p), descricao: p.descricao } : { erro: `Não existe produto com o id "${id}" na loja.` };
  },
});

export const consultarPoliticas = tool({
  name: "consultar_politicas",
  description: "Consulta as políticas da loja: entrega, frete, trocas, devoluções, pagamento e guia de tamanhos. Devolve trechos de documentos.",
  inputSchema: z.object({ pergunta: z.string().min(2).max(300).describe("A dúvida do cliente, em português.") }),
  callback: async ({ pergunta }) => {
    const { buscarTrechos } = await import("../../backend/assistente/comum.mjs");
    const trechos: { texto: string }[] = await buscarTrechos(pergunta, []);
    return { trechos: trechos.map((t) => t.texto) };
  },
});

/* ------------------------------------------------------------------ */
/* Sacola (rotas privadas — exigem login)                              */
/* ------------------------------------------------------------------ */

export const verSacola = tool({
  name: "ver_sacola",
  description:
    "Mostra os itens atuais da sacola do cliente logado, enriquecidos com nome, preço, imagem, subtotal de cada item e o total geral. Só consulta, não altera nada.",
  inputSchema: z.object({}),
  callback: async (_entrada, contexto) => {
    const sacola = await chamarLoja<SacolaApi>(contexto, "GET", "/api/cart");
    const produtos = await lerCatalogo();
    return enriquecerSacola(sacola, produtos);
  },
});

export const adicionarASacola = tool({
  name: "adicionar_a_sacola",
  description:
    "Adiciona um pijama à sacola do cliente logado. Valida produto e tamanho no catálogo, soma a quantidade se o mesmo produto e tamanho já estiverem na sacola (limite de 1 a 10 unidades por item e até 20 itens distintos) e devolve a sacola atualizada.",
  inputSchema: z.object({
    produtoId: z.string().trim().min(1).max(60).describe("ID do produto no catálogo, como 'camisola-limonada'."),
    tamanho: z.string().trim().min(1).max(6).describe("Tamanho desejado, como 'P', 'M', 'G' ou 'GG'."),
    quantidade: z.number().int().min(1).max(LIMITES_SACOLA.unidadesPorItem).default(1).describe("Quantidade a adicionar (1 a 10)."),
  }),
  callback: async ({ produtoId, tamanho, quantidade }, contexto) => {
    const sacola = await chamarLoja<SacolaApi>(contexto, "GET", "/api/cart");
    const produtos = await lerCatalogo();

    const produto = produtos.get(produtoId);
    if (!produto) return { erro: `O produto "${produtoId}" não existe na loja.` };

    const tamanhoValido = resolverTamanho(produto, tamanho);
    if (!tamanhoValido) {
      return {
        erro: `${produto.nome}: o tamanho "${tamanho}" não está disponível. Tamanhos disponíveis: ${tamanhosDoProduto(produto).join(", ")}.`,
      };
    }

    const itensAtuais = (sacola.itens ?? []).map((item) => ({ ...item }));
    const existente = itensAtuais.find((item) => mesmoItem(item, produto.id, tamanhoValido));

    if (existente) {
      const novaQuantidade = existente.quantidade + quantidade;
      if (novaQuantidade > LIMITES_SACOLA.unidadesPorItem) {
        return {
          erro: `${produto.nome} (${tamanhoValido}): o máximo é de ${LIMITES_SACOLA.unidadesPorItem} unidades por item (você já tem ${existente.quantidade} na sacola).`,
        };
      }
      existente.quantidade = novaQuantidade;
    } else {
      if (itensAtuais.length >= LIMITES_SACOLA.itens) {
        return { erro: `A sacola aceita no máximo ${LIMITES_SACOLA.itens} itens diferentes.` };
      }
      itensAtuais.push({ produtoId: produto.id, tamanho: tamanhoValido, quantidade });
    }

    const salva = await chamarLoja<SacolaApi>(contexto, "PUT", "/api/cart", { itens: itensAtuais });
    return enriquecerSacola(salva, produtos);
  },
});

export const alterarQuantidadeSacola = tool({
  name: "alterar_quantidade_sacola",
  description:
    "Altera a quantidade de um item já presente na sacola do cliente logado (1 a 10). Se a quantidade for 0, remove o item da sacola. Devolve a sacola atualizada.",
  inputSchema: z.object({
    produtoId: z.string().trim().min(1).max(60).describe("ID do produto na sacola."),
    tamanho: z.string().trim().min(1).max(6).describe("Tamanho do item na sacola."),
    quantidade: z.number().int().min(0).max(LIMITES_SACOLA.unidadesPorItem).describe("Nova quantidade (1 a 10, ou 0 para remover)."),
  }),
  callback: async ({ produtoId, tamanho, quantidade }, contexto) => {
    const sacola = await chamarLoja<SacolaApi>(contexto, "GET", "/api/cart");
    const itensAtuais = (sacola.itens ?? []).map((item) => ({ ...item }));
    const indice = itensAtuais.findIndex((item) => mesmoItem(item, produtoId, tamanho));

    if (indice === -1) {
      return { erro: `O item "${produtoId}" (tamanho ${tamanho}) não está na sacola.` };
    }

    const novosItens =
      quantidade === 0
        ? itensAtuais.filter((_, i) => i !== indice)
        : itensAtuais.map((item, i) => (i === indice ? { ...item, quantidade } : item));

    const salva = await chamarLoja<SacolaApi>(contexto, "PUT", "/api/cart", { itens: novosItens });
    const produtos = await lerCatalogo();
    return enriquecerSacola(salva, produtos);
  },
});

export const removerDaSacola = tool({
  name: "remover_da_sacola",
  description: "Remove um item específico (produto + tamanho) da sacola do cliente logado e devolve a sacola atualizada.",
  inputSchema: z.object({
    produtoId: z.string().trim().min(1).max(60).describe("ID do produto a remover."),
    tamanho: z.string().trim().min(1).max(6).describe("Tamanho do item a remover."),
  }),
  callback: async ({ produtoId, tamanho }, contexto) => {
    const sacola = await chamarLoja<SacolaApi>(contexto, "GET", "/api/cart");
    const itensAtuais = sacola.itens ?? [];
    const indice = itensAtuais.findIndex((item) => mesmoItem(item, produtoId, tamanho));

    if (indice === -1) {
      return { erro: `O item "${produtoId}" (tamanho ${tamanho}) não está na sacola.` };
    }

    const novosItens = itensAtuais.filter((_, i) => i !== indice);
    const salva = await chamarLoja<SacolaApi>(contexto, "PUT", "/api/cart", { itens: novosItens });
    const produtos = await lerCatalogo();
    return enriquecerSacola(salva, produtos);
  },
});

/* ------------------------------------------------------------------ */
/* Checkout com trava de confirmação (rota privada — exige login)      */
/* ------------------------------------------------------------------ */

const esquemaEntrega = z.object({
  cep: z.string().trim().min(1).max(120).describe("CEP do endereço de entrega."),
  rua: z.string().trim().min(1).max(120).describe("Rua ou logradouro."),
  numero: z.string().trim().min(1).max(120).describe("Número do endereço."),
  complemento: z.string().trim().max(120).optional().default("").describe("Complemento opcional (apto, bloco, etc.)."),
  bairro: z.string().trim().min(1).max(120).describe("Bairro."),
  cidade: z.string().trim().min(1).max(120).describe("Cidade."),
  estado: z.string().trim().min(1).max(120).describe("Estado (UF)."),
});

export const finalizarCompra = tool({
  name: "finalizar_compra",
  description:
    "Finaliza a compra da sacola do cliente logado. Trava de segurança: com confirmado=false (padrão), NÃO envia o pedido e devolve apenas o resumo (itens com preços reais do catálogo, total, endereço e pagamento) para o cliente confirmar. Só envie confirmado=true após confirmação explícita do cliente.",
  inputSchema: z.object({
    entrega: esquemaEntrega,
    pagamento: z.enum(["cartao", "pix"]).describe("Forma de pagamento: 'cartao' ou 'pix'."),
    confirmado: z
      .boolean()
      .default(false)
      .describe("Trava de segurança: mantenha false para gerar o resumo; use true somente após confirmação explícita do cliente."),
  }),
  callback: async ({ entrega, pagamento, confirmado }, contexto) => {
    const sacola = await chamarLoja<SacolaApi>(contexto, "GET", "/api/cart");
    const itensSacola = sacola.itens ?? [];
    if (itensSacola.length === 0) {
      return { erro: "A sacola está vazia. Adicione pelo menos um pijama antes de finalizar a compra." };
    }

    const produtos = await lerCatalogo();
    for (const item of itensSacola) {
      const produto = produtos.get(item.produtoId);
      if (!produto) return { erro: `Um produto da sacola não existe mais na loja ("${item.produtoId}").` };
      if (!resolverTamanho(produto, item.tamanho)) {
        return { erro: `${produto.nome}: o tamanho "${item.tamanho}" não está disponível.` };
      }
      if (!Number.isInteger(item.quantidade) || item.quantidade < 1 || item.quantidade > LIMITES_SACOLA.unidadesPorItem) {
        return { erro: `${produto.nome}: a quantidade precisa ser de 1 a ${LIMITES_SACOLA.unidadesPorItem} unidades.` };
      }
    }

    const entregaLimpa = {
      cep: entrega.cep.trim(),
      rua: entrega.rua.trim(),
      numero: entrega.numero.trim(),
      complemento: (entrega.complemento ?? "").trim(),
      bairro: entrega.bairro.trim(),
      cidade: entrega.cidade.trim(),
      estado: entrega.estado.trim(),
    };

    const sacolaEnriquecida = enriquecerSacola({ itens: itensSacola }, produtos);

    // Trava no código: nunca chama POST /api/checkout sem confirmação explícita.
    if (confirmado !== true) {
      return {
        aguardandoConfirmacao: true as const,
        resumo: {
          itens: sacolaEnriquecida.itens,
          total: sacolaEnriquecida.total,
          entrega: entregaLimpa,
          pagamento,
        },
      };
    }

    const { status, dados } = await chamarLojaComStatus<RespostaCheckoutApi>(contexto, "POST", "/api/checkout", {
      itens: itensSacola.map(({ produtoId, tamanho, quantidade }) => ({ produtoId, tamanho, quantidade })),
      entrega: entregaLimpa,
      pagamento,
    });

    if (status === 202) {
      try {
        await chamarLoja(contexto, "PUT", "/api/cart", { itens: [] });
      } catch {
        // O pedido já foi aceito pelo checkout; não falha a resposta por erro ao limpar a sacola.
      }
    }

    return {
      pedidoId: dados.pedidoId,
      status: dados.status ?? "RECEBIDO",
      total: dados.total,
    };
  },
});

/* ------------------------------------------------------------------ */
/* Pedidos (rotas privadas — exigem login)                             */
/* ------------------------------------------------------------------ */

export const listarPedidos = tool({
  name: "listar_pedidos",
  description: "Lista os pedidos do cliente logado, do mais novo para o mais antigo.",
  inputSchema: z.object({}),
  callback: async (_entrada, contexto) => {
    const pedidos = await chamarLoja<PedidoApi[]>(contexto, "GET", "/api/orders");
    return { pedidos: Array.isArray(pedidos) ? pedidos : [] };
  },
});

export const consultarPedido = tool({
  name: "consultar_pedido",
  description:
    "Consulta os detalhes e o status de um pedido específico do cliente logado pelo número UUID. Se o pedido acabou de ser feito, pode ainda estar em processamento.",
  inputSchema: z.object({
    pedidoId: z.string().trim().min(1).describe("Número do pedido no formato UUID."),
  }),
  callback: async ({ pedidoId }, contexto) => {
    if (!UUID_PEDIDO.test(pedidoId)) {
      return { erro: "Número de pedido inválido. Informe o código UUID completo do pedido." };
    }

    const idNormalizado = pedidoId.toLowerCase();
    try {
      const pedido = await chamarLoja<PedidoApi>(contexto, "GET", `/api/orders/${idNormalizado}`);
      return { encontrado: true as const, ...pedido };
    } catch (erro) {
      if (erro instanceof ErroLoja && erro.status === 404) {
        return {
          encontrado: false as const,
          pedidoId: idNormalizado,
          status: "PROCESSANDO",
          mensagem:
            "Pedido não encontrado ou ainda em processamento. Se você acabou de finalizar a compra, aguarde alguns segundos e consulte novamente.",
        };
      }
      throw erro;
    }
  },
});

/** As ferramentas do agente no ar. */
export const ferramentas = [
  buscarProdutos,
  detalhesDoProduto,
  consultarPoliticas,
  verSacola,
  adicionarASacola,
  alterarQuantidadeSacola,
  removerDaSacola,
  finalizarCompra,
  listarPedidos,
  consultarPedido,
];
