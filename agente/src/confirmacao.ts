/**
 * A trava da compra: o pedido só sai se a última mensagem do agente mostrou o
 * resumo e o cliente respondeu com um "sim" claro. O prompt também pede isso,
 * mas quem preenche "confirmado" é o modelo: aqui quem decide é o código.
 */
import { type Agent, BeforeToolCallEvent } from "@strands-agents/sdk";

const simples = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

const SIM = /\b(sim|confirmo|confirmado|confirmada|pode (fechar|finalizar|comprar|confirmar|concluir|prosseguir|seguir|mandar)|fecha|finaliza|isso mesmo|com certeza|tudo certo|esta certo|tudo correto|esta correto)\b/;
// pergunta, dúvida ou mudança: na incerteza, o agente pergunta de novo
const NAO_E_SIM = /\?|\b(nao|acho|sei la|talvez|sera|quem sabe|depois|espera|calma|mas|so que|muda|mudar|troca|trocar|tira|tirar|coloca|adiciona|cancela)\b/;

export function confirmouClaramente(mensagem: string): boolean {
  const texto = simples(mensagem);
  return SIM.test(texto) && !NAO_E_SIM.test(texto);
}

/** O cliente leu o resumo? Precisa ter total, CEP e forma de pagamento. */
export const mostrouResumo = (resposta: string) => /total/i.test(resposta) && /\d{5}-?\d{3}/.test(resposta) && /\b(pix|cart[ãa]o)/i.test(resposta);

const FALTA_CONFIRMAR =
  "Compra NÃO feita: falta a confirmação explícita do cliente. Chame finalizar_compra com confirmado false, mostre o resumo completo (itens, total dos produtos, endereço e pagamento) e pergunte se pode fechar a compra.";

export function travarCompra(agente: Agent, historico: { papel: string; texto: string }[], mensagem: string): void {
  const ultima = historico.at(-1);
  let liberada = ultima?.papel === "assistente" && mostrouResumo(ultima.texto) && confirmouClaramente(mensagem);

  agente.addHook(BeforeToolCallEvent, (evento) => {
    const { name, input } = evento.toolUse;
    // a sacola mudou depois do resumo: o "sim" era para outra compra
    if (/^(adicionar|alterar|remover)_/.test(name)) liberada = false;
    if (name !== "finalizar_compra" || (input as { confirmado?: unknown } | null)?.confirmado !== true) return;
    if (!liberada) evento.cancel = FALTA_CONFIRMAR;
    liberada = false; // um "sim" vale um pedido só
  });
}
