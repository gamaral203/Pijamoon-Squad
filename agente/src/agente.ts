/**
 * Uma mensagem do cliente logado: confere o limite do dia e chama o agente.
 *
 * O limite é contado aqui, e não na Lambda: quem tem um token válido
 * conseguiria chamar o Runtime direto, sem passar pela Lambda. É o mesmo
 * contador da consultora.
 */
import { Agent, BedrockModel, type Message } from "@strands-agents/sdk";
import { reservarVagaDoDia, RESPOSTA_LIMITE } from "../../backend/assistente/comum.mjs";
import { consultarCep } from "./cep.js";
import { acharResumo, escreverResumo, problemaNaCompra, travarCompra } from "./confirmacao.js";
import { acharInvencoes, PEDIR_RESUMO, pedirCorrecao, respostaSegura, resultadosDasFerramentas } from "./conferencia.js";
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
  const resultado = await agente.invoke(entrada.mensagem, {
    invocationState: { token }, // só as ferramentas leem; não entra na conversa com o modelo
    limits: { turns: MAXIMO_DE_VOLTAS },
  });

  let resposta = limparResposta(resultado.toString());
  if (!resposta) throw new Error(`Resposta vazia do modelo (${resultado.stopReason})`);

  // Produto, link ou preço que não existe não chega ao cliente: o modelo tem
  // uma chance de corrigir e, se não corrigir, o código responde.
  const conversa = [...entrada.historico.map((m) => m.texto), entrada.mensagem].join("\n");
  const conferir = async (texto: string, mensagens: Message[]) =>
    // sem catálogo, só passa o que as ferramentas devolveram
    acharInvencoes(texto, await lerCatalogo().catch(() => new Map()), resultadosDasFerramentas(mensagens), conversa);
  let mensagens = agente.messages.slice(entrada.historico.length);
  // com o resumo da ferramenta em mãos, quem escreve é o código (lá embaixo): não há o que conferir
  const invencoes = acharResumo(resultadosDasFerramentas(mensagens)) ? [] : await conferir(resposta, mensagens);
  let correcao: "nenhuma" | "modelo" | "codigo" = "nenhuma";
  let resumo: ReturnType<typeof acharResumo>;
  const faltouResumo = invencoes.some((i) => /resumo/.test(i));
  if (faltouResumo) {
    resumo = await montarResumo(resultadosDasFerramentas(mensagens), entrada, token);
    if (resumo) correcao = "codigo";
  }
  if (invencoes.length && !resumo) {
    correcao = "codigo";
    if (Date.now() - inicio < TEMPO_PARA_CORRIGIR_MS) {
      try {
        const revisor = new Agent({ model: modelo, systemPrompt: prompt, tools: faltouResumo ? [consultarCep, finalizarCompra] : SO_CONSULTA, messages: [...agente.messages], toolExecutor: "sequential", printer: false });
        travarCompra(revisor, entrada.historico, entrada.mensagem, false);
        const nova = limparResposta((await revisor.invoke(faltouResumo ? PEDIR_RESUMO : pedirCorrecao(invencoes), { invocationState: { token }, limits: { turns: 3 } })).toString());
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
      resposta = respostaSegura(resultados, invencoes.some((i) => /resumo|campo sem|nenhum pedido/.test(i)));
    }
  }
  // o resumo da compra é escrito pelo código, com os dados da ferramenta
  const resultados = resultadosDasFerramentas(mensagens);
  resumo ??= acharResumo(resultados);
  const comprou = resultados.some((r) => typeof (r as { pedidoId?: unknown } | null)?.pedidoId === "string");
  if (resumo && !comprou) resposta = escreverResumo(resumo);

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
