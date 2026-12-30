/**
 * Uma mensagem do cliente logado: confere o limite do dia e chama o agente.
 *
 * O limite é contado aqui, e não na Lambda: quem tem um token válido
 * conseguiria chamar o Runtime direto, sem passar pela Lambda. É o mesmo
 * contador da consultora.
 */
import { Agent, BedrockModel } from "@strands-agents/sdk";
import { reservarVagaDoDia, RESPOSTA_LIMITE } from "../../backend/assistente/comum.mjs";
import { ferramentas } from "./ferramentas.js";
import { PROMPT_PROVISORIO } from "./prompt.js";

export interface Entrada {
  mensagem: string;
  historico: { papel: string; texto: string }[];
}

/** Quantas vezes o modelo pode ser chamado por mensagem (cada ferramenta usada gasta uma). */
const MAXIMO_DE_VOLTAS = 6;

const modelo = new BedrockModel({
  region: "us-east-1",
  modelId: process.env.MODELO_CHAT ?? "amazon.nova-pro-v1:0",
  maxTokens: 800,
  temperature: 0.3,
  stream: false, // a resposta vai inteira para o site
});

/** O Nova às vezes escreve o raciocínio entre <thinking>: o cliente não deve ver. */
const limparResposta = (texto: string) => texto.replace(/<thinking>[\s\S]*?(<\/thinking>|$)/g, "").trim();

export async function conversar(entrada: Entrada, token: string) {
  if (!(await reservarVagaDoDia())) return { resposta: RESPOSTA_LIMITE, limite: true };

  const inicio = Date.now();
  // Um agente novo por mensagem: nada de um cliente sobra na memória para outro.
  const agente = new Agent({
    model: modelo,
    systemPrompt: PROMPT_PROVISORIO,
    tools: ferramentas,
    messages: entrada.historico.map((m) => ({ role: m.papel === "cliente" ? ("user" as const) : ("assistant" as const), content: [{ text: m.texto }] })),
    // uma ferramenta por vez: duas mudanças na sacola ao mesmo tempo se atropelariam
    toolExecutor: "sequential",
    printer: false,
  });
  const resultado = await agente.invoke(entrada.mensagem, {
    invocationState: { token }, // só as ferramentas leem; não entra na conversa com o modelo
    limits: { turns: MAXIMO_DE_VOLTAS },
  });

  const resposta = limparResposta(resultado.toString());
  if (!resposta) throw new Error(`Resposta vazia do modelo (${resultado.stopReason})`);

  console.log(JSON.stringify({ tempoTotalMs: Date.now() - inicio, parada: resultado.stopReason }));
  return { resposta };
}
