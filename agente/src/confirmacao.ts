/**
 * A trava da compra: o pedido só sai se a última mensagem do agente mostrou o
 * resumo e o cliente respondeu com um "sim" claro. O prompt também pede isso,
 * mas quem preenche "confirmado" é o modelo: aqui quem decide é o código.
 */
import { type Agent, BeforeToolCallEvent } from "@strands-agents/sdk";
import { buscarEndereco, formatarCep, ufValida } from "./cep.js";

const simples = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** O texto tem este valor como palavra inteira? ("1" não está em "10") */
const contem = (texto: string, valor: string) => new RegExp(`(?<![\\p{L}\\p{N}])${simples(valor).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(texto);

const TIPO_DE_RUA = /^(rua|r|avenida|av|travessa|praca|alameda|estrada|rodovia|bairro|para|santo|santa|sao)$/;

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

/**
 * Confere e corrige o endereço que o modelo montou; devolve o que está errado
 * (null = pode seguir). O que o CEP informa vale sempre, mesmo que o cliente
 * tenha dito outra rua: o resumo mostra, e ele corrige o CEP. O que o CEP não
 * informa só vale se foi dito na conversa: o modelo às vezes inventa uma rua.
 */
async function conferirEndereco(entrega: Record<string, unknown>, conversa: string): Promise<string | null> {
  // a vírgula separa os campos no resumo
  for (const c of ["rua", "numero", "complemento", "bairro"]) if (entrega[c]) entrega[c] = String(entrega[c]).replace(/\s*,\s*/g, " ").trim();
  const campo = (nome: string) => String(entrega[nome] ?? "").trim();
  // o modelo completa "durvalina" para "Rua Durvalina" e acerta acentos: basta uma palavra própria do nome
  const foiDito = (nome: string) => {
    const valor = simples(campo(nome));
    if (nome === "numero") return contem(conversa, valor) || (/^(s\/?n|sem numero)$/.test(valor) && /\bs\/?n\b|sem numero/.test(conversa));
    const proprias = valor.split(/[^\p{L}\p{N}]+/u).filter((p) => p.length > 2 && !TIPO_DE_RUA.test(p));
    return valor !== "" && (contem(conversa, valor) || proprias.some((p) => contem(conversa, p)));
  };

  const cep = formatarCep(campo("cep"));
  if (!cep) return `o CEP "${campo("cep")}" não tem 8 números. Peça o CEP certo ao cliente e use consultar_cep`;
  if (!conversa.replace(/\D/g, "").includes(cep.replace("-", ""))) return "o cliente não informou esse CEP. Peça o CEP";
  entrega.cep = cep;

  const oficial = await buscarEndereco(cep).catch(() => undefined); // serviços fora do ar: vale o que o cliente disse
  if (oficial === null) return `o CEP ${cep} não existe. Peça para o cliente conferir`;
  if (oficial) {
    entrega.cidade = oficial.cidade;
    entrega.estado = oficial.estado;
    if (oficial.rua) entrega.rua = oficial.rua;
    if (oficial.bairro) entrega.bairro = oficial.bairro;
  }

  const faltam = [
    ...(oficial?.rua || foiDito("rua") ? [] : ["rua"]),
    ...(foiDito("numero") ? [] : ["número"]),
    ...(oficial?.bairro || foiDito("bairro") ? [] : ["bairro"]),
    ...(oficial || foiDito("cidade") ? [] : ["cidade"]),
    ...(ufValida(campo("estado")) ? [] : ["estado"]),
  ];
  return faltam.length ? `falta ${faltam.join(", ")}. Peça ao cliente` : null;
}

/** A forma de pagamento foi escolhida, e não só oferecida ("Pix ou cartão")? */
function escolheuPagamento(pagamento: unknown, historico: { papel: string; texto: string }[], mensagem: string): boolean {
  const forma = pagamento === "pix" ? "pix" : "(cartao|credito)";
  const doCliente = simples([...historico.filter((m) => m.papel === "cliente").map((m) => m.texto), mensagem].join("\n"));
  return new RegExp(`\\b${forma}\\b`).test(doCliente) || historico.some((m) => mostrouResumo(m.texto) && new RegExp(`pagamento\\W*${forma}\\b`).test(simples(m.texto)));
}

interface Resumo {
  itens: { nome: string; tamanho: string; quantidade: number; subtotal: number }[];
  total: number;
  entrega: Record<string, string>;
  pagamento: string;
}

export const reais = (v: number) => `R$ ${v.toFixed(2).replace(".", ",")}`;

/** O resumo escrito pelo código, com o que a ferramenta devolveu: sem campo vazio nem preço esquecido. */
export function escreverResumo({ itens, total, entrega: e, pagamento }: Resumo): string {
  return [
    "Este é o resumo da sua compra:",
    "",
    ...itens.map((i) => `- ${i.quantidade}x ${i.nome}, tamanho ${i.tamanho}: ${reais(i.subtotal)}`),
    "",
    `**Total dos produtos:** ${reais(total)}`,
    `**Entrega:** ${e.rua}, ${e.numero}${e.complemento ? `, ${e.complemento}` : ""}, ${e.bairro}, ${e.cidade} - ${e.estado}, CEP ${e.cep}`,
    `**Pagamento:** ${pagamento === "pix" ? "Pix" : "cartão de crédito"}`,
    "",
    "Posso fechar a compra? Se o endereço não estiver certo, me mande o CEP correto.",
  ].join("\n");
}

/** O último resumo que a finalizar_compra devolveu nestes resultados, se houver. */
export function acharResumo(resultados: unknown[]): Resumo | undefined {
  return (resultados as ({ aguardandoConfirmacao?: boolean; resumo?: Resumo } | null)[]).findLast((r) => r?.aguardandoConfirmacao)?.resumo;
}

/** O que falta para montar o resumo (null = nada). Corrige a "entrega" com o que o CEP informa. */
export async function problemaNaCompra(entrega: Record<string, unknown>, pagamento: unknown, historico: { papel: string; texto: string }[], mensagem: string): Promise<string | null> {
  const conversa = simples([...historico.map((m) => m.texto), mensagem].join("\n"));
  return (await conferirEndereco(entrega, conversa)) ?? (escolheuPagamento(pagamento, historico, mensagem) ? null : "falta a forma de pagamento. Pergunte se é Pix ou cartão");
}

/** Sem "podeComprar" (na correção da resposta), monta o resumo, mas nunca fecha a compra. */
export function travarCompra(agente: Agent, historico: { papel: string; texto: string }[], mensagem: string, podeComprar = true): void {
  const ultima = historico.at(-1);
  const resumo = ultima?.papel === "assistente" && mostrouResumo(ultima.texto) ? simples(ultima.texto) : null;
  let liberada = podeComprar && resumo !== null && confirmouClaramente(mensagem);

  agente.addHook(BeforeToolCallEvent, async (evento) => {
    const { name, input } = evento.toolUse;
    // a sacola mudou depois do resumo: o "sim" era para outra compra
    if (/^(adicionar|alterar|remover)_/.test(name)) liberada = false;
    if (name === "consultar_cep") {
      const numeros = String((input as { cep?: unknown } | null)?.cep ?? "").replace(/\D/g, "");
      const ditos = [...historico.map((m) => m.texto), mensagem].join(" ").replace(/\D/g, "");
      if (!numeros || !ditos.includes(numeros)) evento.cancel = "O cliente ainda não informou o CEP. Peça o CEP, o número da casa e a forma de pagamento.";
      return;
    }
    if (name !== "finalizar_compra") return;

    const { entrega, pagamento, confirmado } = (input ?? {}) as { entrega?: Record<string, unknown>; pagamento?: unknown; confirmado?: unknown };
    if (!entrega) return; // a própria ferramenta recusa
    const problema = await problemaNaCompra(entrega, pagamento, historico, mensagem);
    if (problema) {
      evento.cancel = `Compra NÃO feita e resumo NÃO montado: ${problema}. Não mostre resumo ainda.`;
      return;
    }
    if (confirmado !== true) return;

    // o "sim" vale só para o que estava no resumo
    const igualAoResumo = ["cep", "rua", "numero", "bairro", "cidade"].every((c) => resumo !== null && contem(resumo, String(entrega[c]))) && resumo?.includes(pagamento === "pix" ? "pix" : "cartao");
    if (!liberada || !igualAoResumo) evento.cancel = FALTA_CONFIRMAR;
    liberada = false; // um "sim" vale um pedido só
  });
}
