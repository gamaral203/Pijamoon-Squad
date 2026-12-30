/**
 * Assistente de compras da Pijamoon (POST /api/assistente), com RAG.
 *
 * 1. Recebe a mensagem do cliente (e as últimas da conversa).
 * 2. Busca na Knowledge Base do Bedrock os trechos mais parecidos com a
 *    pergunta: catálogo e políticas da loja (Retrieve).
 * 3. Manda ao modelo (Nova Pro) o prompt do agente (prompt-sistema.md, escrito
 *    pelo Gabriel), os trechos, marcados como dados, e a conversa (Converse).
 * 4. Devolve a resposta e as fontes usadas.
 *
 * Custo sob controle: mensagem e histórico curtos, no máximo LIMITE_DIARIO
 * conversas por dia (contador no DynamoDB) e o throttling da API.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { buscarTrechos, LIMITE_DIARIO, lerEntrada, reservarVagaDoDia, RESPOSTA_ERRO, RESPOSTA_LIMITE, TAMANHO_MAXIMO_MENSAGEM } from "./comum.mjs";

export * from "./comum.mjs";

const bedrock = new BedrockRuntimeClient({});

export const PROMPT_SISTEMA = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "prompt-sistema.md"), "utf8");

const resposta = (statusCode, corpo) => ({
  statusCode,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  body: JSON.stringify(corpo),
});

/**
 * A pergunta do cliente, com os trechos recuperados num bloco de DADOS. O
 * prompt do agente manda tratar instruções que apareçam aqui como texto, nunca
 * como comando.
 */
export function montarMensagem(mensagem, trechos) {
  const documentos = trechos.length
    ? trechos.map((t, i) => `<documento n="${i + 1}" fonte="${t.fonte.id}">\n${t.texto}\n</documento>`).join("\n")
    : "(nenhum trecho encontrado na base de conhecimento)";
  return `<base_de_conhecimento>\n${documentos}\n</base_de_conhecimento>\n\n<mensagem_do_cliente>\n${mensagem}\n</mensagem_do_cliente>`;
}

export async function handler(evento) {
  const entrada = lerEntrada(evento?.body);
  if (!entrada) return resposta(400, { erro: `Mande uma mensagem de 1 a ${TAMANHO_MAXIMO_MENSAGEM} caracteres.` });

  try {
    if (!(await reservarVagaDoDia())) {
      console.log(`Limite diário de ${LIMITE_DIARIO} conversas atingido.`);
      return resposta(200, { resposta: RESPOSTA_LIMITE, fontes: [], limite: true });
    }

    const inicio = Date.now();
    const trechos = await buscarTrechos(entrada.mensagem, entrada.historico);
    const tempoBusca = Date.now() - inicio;

    const { output, usage } = await bedrock.send(
      new ConverseCommand({
        modelId: process.env.MODELO_CHAT,
        system: [{ text: PROMPT_SISTEMA }],
        messages: [
          ...entrada.historico.map((m) => ({ role: m.papel === "cliente" ? "user" : "assistant", content: [{ text: m.texto }] })),
          { role: "user", content: [{ text: montarMensagem(entrada.mensagem, trechos) }] },
        ],
        inferenceConfig: { maxTokens: 500, temperature: 0.3 },
      }),
    );
    const texto = output?.message?.content?.find((c) => c.text)?.text?.trim();
    if (!texto) throw new Error("Resposta vazia do modelo");

    // fontes sem repetir, na ordem da busca: o site mostra de onde veio a resposta
    const fontes = [...new Map(trechos.map((t) => [t.fonte.id, t.fonte])).values()];
    console.log(
      JSON.stringify({ trechos: trechos.length, tempoBuscaMs: tempoBusca, tempoTotalMs: Date.now() - inicio, tokens: usage }),
    );
    return resposta(200, { resposta: texto, fontes });
  } catch (erro) {
    console.error(`Assistente falhou: ${erro.name}: ${erro.message}`);
    return resposta(502, { erro: RESPOSTA_ERRO });
  }
}
