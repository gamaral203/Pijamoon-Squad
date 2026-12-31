/**
 * O "sim" do cliente ao resumo. Aqui o modelo não participa: com o resumo na
 * última mensagem e um sim claro, o código confere e fecha a compra. O modelo às
 * vezes dizia que tinha comprado sem comprar.
 */
import type { ToolContext } from "@strands-agents/sdk";
import { acharResumo, confirmouClaramente, escreverResumo, reais } from "./confirmacao.js";
import { finalizarCompra } from "./ferramentas.js";

type Entrada = Parameters<typeof finalizarCompra.invoke>[0];

/** O endereço e o pagamento do resumo que o código escreveu (null = não é um resumo nosso). */
export function lerResumo(texto: string): Pick<Entrada, "entrega" | "pagamento"> | null {
  const e = /\*\*Entrega:\*\* ([^,\n]+), ([^,\n]+)(?:, ([^,\n]+))?, ([^,\n]+), ([^,\n]+) - ([A-Z]{2}), CEP (\d{5}-\d{3})/.exec(texto);
  const p = /\*\*Pagamento:\*\* (Pix|cartão de crédito)/.exec(texto);
  if (!e || !p) return null;
  return {
    entrega: { rua: e[1]!, numero: e[2]!, complemento: e[3] ?? "", bairro: e[4]!, cidade: e[5]!, estado: e[6]!, cep: e[7]! },
    pagamento: p[1] === "Pix" ? "pix" : "cartao",
  };
}

/** Chama a finalizar_compra direto, como o modelo faria. */
export const chamarFinalizar = (entrada: Pick<Entrada, "entrega" | "pagamento">, confirmado: boolean, token: string): Promise<unknown> =>
  finalizarCompra.invoke({ ...entrada, confirmado }, { invocationState: { token } } as unknown as ToolContext);

/** A resposta ao "sim", ou null se esta mensagem não é a confirmação de um resumo. */
export async function fecharSeConfirmou(historico: { papel: string; texto: string }[], mensagem: string, token: string): Promise<string | null> {
  const ultima = historico.at(-1);
  if (ultima?.papel !== "assistente" || !confirmouClaramente(mensagem)) return null;
  const compra = lerResumo(ultima.texto);
  if (!compra) return null;

  // o resumo de agora tem de ser igual ao que o cliente leu: a sacola pode ter mudado em outra aba
  const atual = await chamarFinalizar(compra, false, token);
  const resumo = acharResumo([atual]);
  if (!resumo) return `Não fechei a compra: ${(atual as { erro?: string }).erro ?? "não consegui conferir a sua sacola"}`;
  const texto = escreverResumo(resumo);
  if (!ultima.texto.includes(texto)) return `Sua sacola mudou depois do resumo, então ainda não fechei a compra. ${texto}`;

  let pedido: { pedidoId?: string; total?: number; erro?: string };
  try {
    pedido = (await chamarFinalizar(compra, true, token)) as typeof pedido;
  } catch (erro) {
    // sem repetir: o pedido pode ter entrado mesmo com a resposta perdida
    console.error(`Compra confirmada falhou: ${(erro as Error).name}`);
    return "Não recebi a confirmação da loja. Antes de tentar de novo, confira em Meus pedidos se a compra entrou.";
  }
  if (!pedido.pedidoId) return `Não consegui fechar a compra: ${pedido.erro ?? "a loja não devolveu o número do pedido. Confira em Meus pedidos."}`;
  return `Compra feita!\n\n**Número do pedido:** ${pedido.pedidoId}\n**Total dos produtos:** ${reais(pedido.total ?? resumo.total)}\n\nVocê acompanha em Meus pedidos.`;
}
