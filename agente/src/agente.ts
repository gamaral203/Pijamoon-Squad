/**
 * Uma mensagem do cliente logado: confere o limite do dia e chama o agente.
 *
 * O limite é contado aqui, e não na Lambda: quem tem um token válido
 * conseguiria chamar o Runtime direto, sem passar pela Lambda. É o mesmo
 * contador da consultora.
 */
import { AfterToolCallEvent, Agent, BedrockModel, type JSONValue, type Message, type MessageData, type ToolContext } from "@strands-agents/sdk";
import { reservarVagaDoDia, RESPOSTA_LIMITE } from "../../backend/assistente/comum.mjs";
import { consultarCep } from "./cep.js";
import { acharResumo, escreverResumo, problemaNaCompra, travarCompra } from "./confirmacao.js";
import { acharAcaoFalsa, acharInvencoes, ferramentasChamadas, mudaSacola, PEDIR_ACAO, PEDIR_RESUMO, pedirCorrecao, porLinks, respostaSegura, resultadosDasFerramentas } from "./conferencia.js";
import { buscarProdutos, consultarPoliticas, detalhesDoProduto, ferramentas, finalizarCompra, lerCatalogo, listarPedidos, verSacola } from "./ferramentas.js";
import { chamarFinalizar, fecharSeConfirmou } from "./fechamento.js";
import { PROMPT_PROVISORIO } from "./prompt.js";

export interface Entrada {
  mensagem: string;
  historico: { papel: string; texto: string }[];
}

/** Quantas vezes o modelo pode ser chamado por mensagem (cada ferramenta usada gasta uma). */
const MAXIMO_DE_VOLTAS = 6;

/** Depois disso não dá tempo de corrigir a resposta: a Lambda do chat espera 30 s. */
const TEMPO_PARA_CORRIGIR_MS = 15_000;

/** Na correção o agente só consulta e monta o resumo: a trava barra qualquer compra. */
const SO_CONSULTA = [buscarProdutos, detalhesDoProduto, consultarPoliticas, consultarCep, verSacola, listarPedidos, finalizarCompra];

const modelo = new BedrockModel({
  region: "us-east-1",
  modelId: process.env.MODELO_CHAT ?? "us.amazon.nova-pro-v1:0",
  maxTokens: 800,
  temperature: 0.3,
  stream: false, // a resposta vai inteira para o site
});

const FALA_DE_PRODUTO = /\bp\w{1,3}jama|camisola|conjunto|baby ?doll|presente|fresqu|fresc|quentinh|verao|inverno|calor|\bfrio\b/;
const OUTRO_ASSUNTO = /frete|entrega|\bcep\b|troca|devol|reembols|cancel|pedido|remov|\btir[ae]|pagar|pagamento|\bpix\b|cartao|boleto|parcel|desconto|cupom|instruc/;

/**
 * Pedido de produto: o código já busca e entrega o resultado como se o modelo
 * tivesse pedido. Poupa uma ida ao modelo (1 a 2 s), e ele não responde de memória,
 * o que obrigaria a corrigir a resposta. Falhou? O modelo busca sozinho.
 */
async function buscarAntes(mensagem: string): Promise<MessageData[]> {
  const texto = mensagem.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (!FALA_DE_PRODUTO.test(texto) || OUTRO_ASSUNTO.test(texto)) return [];
  const pedido = mensagem.slice(0, 100);
  const achado = await buscarProdutos.invoke({ pedido }).catch(() => null);
  if (!achado || "erro" in achado) return [];
  return [
    { role: "assistant", content: [{ toolUse: { name: buscarProdutos.name, toolUseId: "busca-antecipada", input: { pedido } } }] },
    { role: "user", content: [{ toolResult: { toolUseId: "busca-antecipada", status: "success", content: [{ json: achado as unknown as JSONValue }] } }] },
  ];
}

/** Pedido que muda a sacola junto com o endereço: "coloca mais uma e fecha no Pix". */
const MEXE_NA_SACOLA = /pijama|camisola|conjunto|tamanho|mud[ae]|troc|tir[ae]|remov|coloc|adicion|\bmais\b/i;

/** O Nova às vezes escreve o raciocínio entre <thinking>: o cliente não deve ver. */
const limparResposta = (texto: string) => texto.replace(/<thinking>[\s\S]*?(<\/thinking>|$)/g, "").replace(/<\/?response>/g, "").trim();

export async function conversar(entrada: Entrada, token: string) {
  if (!(await reservarVagaDoDia())) return { resposta: RESPOSTA_LIMITE, limite: true };
  const { resposta } = await responder(entrada, token);
  return { resposta };
}

/** A resposta do agente, já conferida com o catálogo. Os testes de conversa (testar.ts) entram por aqui. */
export async function responder(entrada: Entrada, token: string, prompt = PROMPT_PROVISORIO) {
  const inicio = Date.now();
  const fechamento = await fecharSeConfirmou(entrada.historico, entrada.mensagem, token);
  if (fechamento) {
    console.log(JSON.stringify({ tempoTotalMs: Date.now() - inicio, parada: "fechamento" }));
    return { resposta: fechamento, mensagens: [] as Message[], invencoes: [] as string[], correcao: "nenhuma" as const };
  }
  // Um agente novo por mensagem: nada de um cliente sobra na memória para outro.
  const agente = new Agent({
    model: modelo,
    systemPrompt: prompt,
    tools: [...ferramentas, consultarCep],
    messages: entrada.historico.map((m) => ({ role: m.papel === "cliente" ? ("user" as const) : ("assistant" as const), content: [{ text: m.texto }] })),
    // uma ferramenta por vez: duas mudanças na sacola ao mesmo tempo se atropelariam
    toolExecutor: "sequential",
    printer: false,
  });
  travarCompra(agente, entrada.historico, entrada.mensagem);
  // o resumo é escrito pelo código: com os dados em mãos, o modelo para e poupa até três idas
  let resumo: ReturnType<typeof acharResumo>;
  agente.addHook(AfterToolCallEvent, async (evento) => {
    const devolvido = evento.result.content.map((c) => (c.type === "jsonBlock" ? c.json : null));
    if (evento.toolUse.name === "finalizar_compra") resumo = acharResumo(devolvido);
    // se a mensagem também mexe na sacola, o modelo precisa terminar isso antes
    else if (evento.toolUse.name === "consultar_cep" && !MEXE_NA_SACOLA.test(entrada.mensagem)) resumo = await montarResumo(devolvido, entrada, token);
    if (resumo) agente.cancel({ message: "Resumo pronto.", afterCurrentTools: true });
  });
  const resultado = await agente.invoke([{ role: "user", content: [{ text: entrada.mensagem }] }, ...(await buscarAntes(entrada.mensagem))], {
    invocationState: { token }, // só as ferramentas leem; não entra na conversa com o modelo
    limits: { turns: MAXIMO_DE_VOLTAS },
  });

  let resposta = limparResposta(resultado.toString());
  if (!resposta && !resumo) throw new Error(`Resposta vazia do modelo (${resultado.stopReason})`);

  // Produto, link ou preço que não existe não chega ao cliente: o modelo tem
  // uma chance de corrigir e, se não corrigir, o código responde.
  const conversa = [...entrada.historico.map((m) => m.texto), entrada.mensagem].join("\n");
  const conferir = async (texto: string, mensagens: Message[]) => {
    const resultados = resultadosDasFerramentas(mensagens);
    const acaoFalsa = acharAcaoFalsa(texto, ferramentasChamadas(mensagens), resultados);
    // sem catálogo, só passa o que as ferramentas devolveram
    return [...(acaoFalsa ? [acaoFalsa] : []), ...acharInvencoes(texto, await lerCatalogo().catch(() => new Map()), resultados, conversa)];
  };
  let mensagens = agente.messages.slice(entrada.historico.length);
  // com o resumo da ferramenta em mãos, quem escreve é o código (lá embaixo): não há o que conferir
  const invencoes = resumo ? [] : await conferir(resposta, mensagens);
  let correcao: "nenhuma" | "modelo" | "codigo" = "nenhuma";
  // nada mudou ainda, então o modelo pode agir de verdade na correção, sem risco de repetir
  const faltouAgir = invencoes.some((i) => /não aconteceu|não foi feita/.test(i)) && !ferramentasChamadas(mensagens).some(mudaSacola);
  const faltouResumo = invencoes.some((i) => /resumo/.test(i));
  if (faltouResumo) {
    resumo = await montarResumo(resultadosDasFerramentas(mensagens), entrada, token);
    if (resumo) correcao = "codigo";
  }
  if (invencoes.length && !resumo) {
    correcao = "codigo";
    if (Date.now() - inicio < TEMPO_PARA_CORRIGIR_MS) {
      try {
        const revisor = new Agent({ model: modelo, systemPrompt: prompt, tools: faltouResumo ? [consultarCep, finalizarCompra] : faltouAgir ? [...ferramentas, consultarCep] : SO_CONSULTA, messages: [...agente.messages], toolExecutor: "sequential", printer: false });
        travarCompra(revisor, entrada.historico, entrada.mensagem, false);
        const nova = limparResposta((await revisor.invoke(faltouResumo ? PEDIR_RESUMO : faltouAgir ? PEDIR_ACAO : pedirCorrecao(invencoes), { invocationState: { token }, limits: { turns: 3 } })).toString());
        mensagens = revisor.messages.slice(entrada.historico.length);
        // com o resumo da ferramenta em mãos, quem escreve é o código (logo abaixo)
        if (nova && (acharResumo(resultadosDasFerramentas(mensagens)) || !(await conferir(nova, mensagens)).length)) {
          resposta = nova;
          correcao = "modelo";
        }
      } catch (erro) {
        console.error(`Correção falhou: ${(erro as Error).name}`);
      }
    }
    if (correcao === "codigo") {
      const resultados = resultadosDasFerramentas(mensagens);
      // o modelo nem buscou: o código busca com as palavras do cliente
      if (!resultados.length) resultados.push(await buscarProdutos.invoke({ pedido: entrada.mensagem.slice(0, 100) }).catch(() => null));
      resposta = faltouAgir ? await dizerSacola(token) : respostaSegura(resultados, invencoes.some((i) => /resumo|campo sem|nenhum pedido/.test(i)));
    }
  }
  // o resumo da compra é escrito pelo código, com os dados da ferramenta
  const resultados = resultadosDasFerramentas(mensagens);
  resumo ??= acharResumo(resultados);
  const comprou = resultados.some((r) => typeof (r as { pedidoId?: unknown } | null)?.pedidoId === "string");
  if (resumo && !comprou) resposta = escreverResumo(resumo);
  else resposta = porLinks(resposta, await lerCatalogo().catch(() => new Map()));

  console.log(JSON.stringify({ tempoTotalMs: Date.now() - inicio, parada: resultado.stopReason, invencoes: invencoes.length, correcao }));
  return { resposta, mensagens, invencoes, correcao };
}

/** O modelo já achou o endereço completo pelo CEP, mas escreveu o resumo sozinho: o código chama a ferramenta por ele. */
async function montarResumo(resultados: unknown[], { historico, mensagem }: Entrada, token: string) {
  const endereco = (resultados as (Record<string, unknown> | null)[]).findLast((r) => Array.isArray(r?.faltam) && !r.faltam.length);
  if (!endereco) return undefined;
  const { faltam: _, proximoPasso: __, pagamento, ...entrega } = endereco;
  try {
    if (await problemaNaCompra(entrega, pagamento, historico, mensagem)) return undefined;
    return acharResumo([await chamarFinalizar({ entrega, pagamento } as Parameters<typeof chamarFinalizar>[0], false, token)]);
  } catch (erro) {
    console.error(`Resumo pelo código falhou: ${(erro as Error).name}`);
    return undefined;
  }
}

/** Último recurso quando o pedido era sobre a sacola: mostra como ela está de verdade. */
async function dizerSacola(token: string): Promise<string> {
  try {
    const { itens } = (await verSacola.invoke({}, { invocationState: { token } } as unknown as ToolContext)) as { itens: { nome: string; tamanho: string; quantidade: number }[] };
    if (!itens.length) return "Sua sacola está vazia agora.";
    return `Sua sacola está assim:\n\n${itens.map((i) => `- ${i.quantidade}x ${i.nome}, tamanho ${i.tamanho}`).join("\n")}\n\nO que você quer mudar? Me diga o pijama e o tamanho.`;
  } catch {
    return "Não consegui abrir a sua sacola agora. Tente de novo em instantes.";
  }
}
