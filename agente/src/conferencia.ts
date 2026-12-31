/**
 * Confere a resposta do agente com o catálogo antes de ela chegar ao cliente.
 * O prompt pede para não inventar, mas o modelo às vezes inventa mesmo assim:
 * aqui o código barra produto, link ou preço que não existe, preço de um
 * produto dado a outro e produto recomendado de memória, sem consultar a loja.
 */
import type { Message } from "@strands-agents/sdk";
import type { Produto } from "./ferramentas.js";
import { urlLoja } from "./loja.js";

const simples = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const reais = (valor: number) => `R$ ${valor.toFixed(2).replace(".", ",")}`;

/** "Pijama Jardim Encantado", "Camisola de Inverno": nomes próprios, com iniciais maiúsculas. */
const NOME = /(?<!\p{L})(?:Pijama|Camisola|Conjunto)(?: (?:d[aeo]s?|com|e|em))*(?: \p{Lu}\p{L}+(?: (?:d[aeo]s?|com|e|em)(?= \p{Lu}))*)+/gu;
const LINK = /(?:https?:\/\/|www\.)[^\s)\]>"'*]+/gi;
const PRECO = /R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/g;

const paraNumero = (t: string) => Number(/,\d{1,2}$|\.\d{3}/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t);

/** Tudo o que as ferramentas devolveram nestas mensagens. */
export function resultadosDasFerramentas(mensagens: readonly Message[]): unknown[] {
  return mensagens.flatMap((m) =>
    m.content.flatMap((b) => (b.type === "toolResultBlock" ? b.content.map((c) => (c.type === "jsonBlock" ? c.json : c.type === "textBlock" ? c.text : null)) : [])),
  );
}

/**
 * Lista o que a resposta tem de inventado (vazia = pode ir para o cliente).
 * "resultados" é o que as ferramentas devolveram agora; "conversa", o que já foi dito.
 */
export function acharInvencoes(resposta: string, produtos: ReadonlyMap<string, Produto>, resultados: unknown[], conversa = ""): string[] {
  const devolvido = JSON.stringify(resultados);
  const conhecido = `${conversa}\n${devolvido}`;
  const invencoes = new Set<string>();

  for (const [bruto] of resposta.matchAll(LINK)) {
    const link = bruto.replace(/[.,;:!?]+$/, "");
    if (link.replace(/\/$/, "") === urlLoja()) continue;
    const id = link.startsWith(`${urlLoja()}/produto/`) ? /\/produto\/([a-z0-9-]+)\.html$/.exec(link)?.[1] : undefined;
    if (!id || !produtos.has(id)) invencoes.add(`link ${link}`);
    // sem consultar agora, a descrição sairia da imaginação do modelo
    else if (!devolvido.includes(`"${id}"`)) invencoes.add(`"${produtos.get(id)!.nome}" sem consultar as ferramentas agora`);
  }

  const nomes = [...produtos.values()].map((p) => simples(p.nome));
  const textoConhecido = simples(conhecido);
  for (const [nome] of resposta.replace(LINK, " ").matchAll(NOME)) {
    const n = simples(nome);
    // vale o nome inteiro, o começo dele ("Pijama Poá") ou o nome seguido de outra palavra ("Camisola Limonada Tamanho M")
    const existe = nomes.some((real) => `${real} `.startsWith(`${n} `) || `${n} `.startsWith(`${real} `));
    if (!existe && !textoConhecido.includes(n)) invencoes.add(`produto "${nome}"`);
  }

  const precos = new Set([...produtos.values()].map((p) => p.preco));
  for (const [numero] of conhecido.matchAll(/\d+(?:[.,]\d+)*/g)) precos.add(paraNumero(numero));
  for (const [texto, numero] of resposta.matchAll(PRECO)) if (!precos.has(paraNumero(numero!))) invencoes.add(`preço ${texto}`);

  // o preço que vem depois do nome de um produto tem de ser o dele, ou um total da sacola
  const totais = [...devolvido.matchAll(/"(?:sub)?total":(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  const citados = [...produtos.values()]
    .flatMap((produto) => [...resposta.matchAll(new RegExp(produto.nome, "gi"))].map((m) => ({ produto, inicio: m.index })));
  const nomesCitados = [...resposta.matchAll(NOME)].map((m) => m.index); // inclui os abreviados
  citados.forEach(({ produto, inicio }) => {
    for (const [texto, numero] of resposta.slice(inicio, nomesCitados.find((n) => n > inicio)).matchAll(PRECO)) {
      const valor = paraNumero(numero!);
      const deOutro = [...produtos.values()].some((p) => p.preco === valor);
      if (deOutro && valor !== produto.preco && !totais.includes(valor)) invencoes.add(`preço ${texto} para "${produto.nome}"`);
    }
  });

  // resumo de compra só com os dados da finalizar_compra; "[estado]" é campo que o modelo não preencheu
  const buraco = /\[[^\]\n]+\](?!\()/.exec(resposta);
  if (buraco) invencoes.add(`campo sem preencher: ${buraco[0]}`);
  // pedir confirmação com um pagamento já escolhido é resumo; citar Pix e cartão é só a pergunta
  const escolheuPagamento = /pagamento\W*(pix|cart[ãa]o)/i.test(resposta) && !(/pix/i.test(resposta) && /cart[ãa]o/i.test(resposta));
  const pareceResumo = escolheuPagamento && /total|resumo|confirm|corret|posso (fechar|finalizar)/i.test(resposta);
  if (pareceResumo && !/"(aguardandoConfirmacao|pedidoId)":/.test(devolvido)) invencoes.add("resumo da compra sem chamar finalizar_compra com confirmado false");

  // dizer que comprou sem existir pedido é tão grave quanto inventar produto
  const temPedido = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(conhecido);
  if (!temPedido && /(compra|pedido) (foi |está )?(finalizad|conclu[ií]d|confirmad|realizad|feit)[ao]/i.test(resposta)) invencoes.add("compra concluída, mas nenhum pedido foi criado");

  return [...invencoes];
}

/** O recado para o modelo escrever a resposta de novo. */
export const pedirCorrecao = (invencoes: string[]) =>
  `[Aviso do sistema, não do cliente] Sua última resposta não foi enviada, porque tem dados errados ou não confirmados: ${invencoes.join("; ")}. ` +
  "Se for falar de produtos, use buscar_produtos agora, com o que o cliente procura. Escreva a resposta de novo só com o que as ferramentas devolverem. " +
  "Se não houver opção como o cliente quer (por exemplo, mais barata), diga isso e mostre a mais próxima que existe. Não mencione este aviso nem peça desculpas por ele.";

/** O recado quando o modelo escreveu o resumo da compra por conta própria. */
export const PEDIR_RESUMO =
  "[Aviso do sistema, não do cliente] Não escreva o resumo você mesmo. Chame finalizar_compra agora, com confirmado false, usando o CEP, o endereço e o pagamento que o cliente já deu nesta conversa. Os itens vêm da sacola. Se faltar algum dado, peça ao cliente só o que falta, sem mencionar este aviso.";

/** Resposta montada pelo código, quando nem a correção serviu. */
export function respostaSegura(resultados: unknown[], fechandoCompra = false): string {
  const objetos = resultados.filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
  // compra feita nunca pode sumir da resposta
  const pedido = objetos.findLast((r) => typeof r.pedidoId === "string" && typeof r.total === "number" && r.encontrado === undefined);
  if (pedido) return `Sua compra foi feita! Número do pedido: ${pedido.pedidoId}. Total dos produtos: ${reais(pedido.total as number)}.`;

  if (fechandoCompra) return "Para montar o resumo da compra, me confirme em uma mensagem só: o CEP (8 números), o número da casa e se o pagamento é Pix ou cartão.";

  const achados = (objetos.findLast((r) => Array.isArray(r.produtos) && r.produtos.length)?.produtos ?? []) as { nome: string; preco: number; link: string }[];
  if (achados.length) {
    const lista = achados.slice(0, 3).map((p) => `- [${p.nome}](${p.link}): ${reais(p.preco)}`);
    return `O que encontrei no nosso catálogo mais perto do que você pediu:\n\n${lista.join("\n")}`;
  }
  return "Não consegui confirmar essa informação no nosso catálogo. Me conta de novo o que você procura?";
}
