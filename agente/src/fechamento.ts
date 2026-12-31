/**
 * O "sim" do cliente ao resumo, e o "já paguei" do Pix. Aqui o modelo não participa: com o resumo na
 * última mensagem e um sim claro, o código confere e fecha a compra. O modelo às
 * vezes dizia que tinha comprado sem comprar.
 *
 * No cartão, o sim cria o pedido. No Pix, o sim gera um código simulado (o site
 * desenha o QR Code) e o pedido só é criado quando o cliente marca como pago.
 */
import { createHash } from "node:crypto";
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

/** O site (ts/assistente.ts) procura este código na resposta para desenhar o QR Code. Não é um Pix de verdade. */
const CODIGO_PIX = /PIX-SIMULADO-[0-9A-F]{8}/;

/** O código sai do resumo: se a sacola, o endereço ou o total mudar, o código muda. */
const codigoPix = (resumo: string) => `PIX-SIMULADO-${createHash("sha256").update(resumo).digest("hex").slice(0, 8).toUpperCase()}`;

const semAcento = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** "Já paguei" (o botão do chat manda isto), "pix pago", "fiz o pagamento". Dúvida ou negação não valem. */
export function avisouPagamento(mensagem: string): boolean {
  const texto = semAcento(mensagem);
  return /\b(paguei|pix pago|(fiz|feito|realizei|efetuei) o (pix|pagamento)|(pix|pagamento) (feito|realizado|efetuado))\b/.test(texto) && !/\?|\b(nao|ainda|acho|se|quando|outro)\b/.test(texto);
}

/** O Pix que ainda espera pagamento: some se depois dele veio outro resumo ou o número do pedido. */
function pixAberto(historico: { papel: string; texto: string }[]): string | null {
  const doAgente = historico.filter((m) => m.papel === "assistente").map((m) => m.texto);
  const texto = doAgente.findLast((t) => CODIGO_PIX.test(t) || lerResumo(t) || /número do pedido/i.test(t));
  return texto && CODIGO_PIX.test(texto) ? texto : null;
}

/** A resposta ao "sim" ou ao "já paguei", ou null se a mensagem não é nenhum dos dois. */
export async function fecharSeConfirmou(historico: { papel: string; texto: string }[], mensagem: string, token: string): Promise<string | null> {
  const pix = pixAberto(historico);
  if (pix && avisouPagamento(mensagem)) return fecharPix(pix, token);

  const ultima = historico.at(-1);
  if (ultima?.papel !== "assistente" || !confirmouClaramente(mensagem)) return null;
  if (pix === ultima.texto) return "Seu Pix ainda está esperando o pagamento. Toque em **Já paguei** abaixo do QR Code, ou escreva \"já paguei\", e eu fecho o pedido.";
  const compra = lerResumo(ultima.texto);
  if (!compra) return null;

  // o resumo de agora tem de ser igual ao que o cliente leu: a sacola pode ter mudado em outra aba
  const atual = await chamarFinalizar(compra, false, token);
  const resumo = acharResumo([atual]);
  if (!resumo) return `Não fechei a compra: ${(atual as { erro?: string }).erro ?? "não consegui conferir a sua sacola"}`;
  const texto = escreverResumo(resumo);
  if (!ultima.texto.includes(texto)) return `Sua sacola mudou depois do resumo, então ainda não fechei a compra. ${texto}`;

  if (compra.pagamento === "pix") return escreverPix(resumo);
  return comprar(compra, resumo.total, token);
}

/** O Pix de mentira. Leva a entrega junto, para fechar mesmo que o resumo saia do histórico. */
function escreverPix(resumo: NonNullable<ReturnType<typeof acharResumo>>): string {
  const texto = escreverResumo(resumo);
  const entrega = /\*\*Entrega:\*\* .+/.exec(texto)![0];
  return [
    "Pix gerado! É uma simulação: nenhum dinheiro sai da sua conta.",
    "",
    `**Valor:** ${reais(resumo.total)}`,
    entrega,
    "**Pagamento:** Pix",
    `**Código:** ${codigoPix(texto)}`,
    "",
    "O pedido só é feito depois do pagamento. Quando pagar, toque em **Já paguei**.",
  ].join("\n");
}

async function fecharPix(pix: string, token: string): Promise<string> {
  const compra = lerResumo(pix);
  if (!compra) return "Não consegui ler esse Pix. Peça para fechar a compra de novo, e eu gero outro.";
  const atual = await chamarFinalizar(compra, false, token);
  const resumo = acharResumo([atual]);
  // sacola vazia: o primeiro "já paguei" pode ter funcionado e a resposta se perdido
  if (!resumo) return `Não fechei a compra: ${(atual as { erro?: string }).erro ?? "não consegui conferir a sua sacola"} Se você já tinha marcado este Pix como pago, confira em Meus pedidos.`;
  const texto = escreverResumo(resumo);
  if (codigoPix(texto) !== CODIGO_PIX.exec(pix)![0]) return `Sua sacola mudou depois que gerei o Pix, então ele não vale mais e o pedido não foi feito. ${texto}`;
  return comprar(compra, resumo.total, token);
}

/** Cria o pedido, uma vez só. */
async function comprar(compra: Pick<Entrada, "entrega" | "pagamento">, total: number, token: string): Promise<string> {
  let pedido: { pedidoId?: string; total?: number; erro?: string };
  try {
    pedido = (await chamarFinalizar(compra, true, token)) as typeof pedido;
  } catch (erro) {
    // sem repetir: o pedido pode ter entrado mesmo com a resposta perdida
    console.error(`Compra confirmada falhou: ${(erro as Error).name}`);
    return "Não recebi a confirmação da loja. Antes de tentar de novo, confira em Meus pedidos se a compra entrou.";
  }
  if (!pedido.pedidoId) return `Não consegui fechar a compra: ${pedido.erro ?? "a loja não devolveu o número do pedido. Confira em Meus pedidos."}`;
  return `${compra.pagamento === "pix" ? "Pagamento recebido (simulação). " : ""}Compra feita!\n\n**Número do pedido:** ${pedido.pedidoId}\n**Total dos produtos:** ${reais(pedido.total ?? total)}\n\nVocê acompanha em Meus pedidos.`;
}
