/**
 * Protótipo: conversa com o agente de compras pelo terminal, no seu PC.
 * Usa o perfil "desafio" do AWS CLI para chamar o Nova Pro no Bedrock.
 *   npm run conversar
 */
import { Agent, BedrockModel } from "@strands-agents/sdk";
import readline from "node:readline/promises";
import { buscarProdutos, detalhesDoProduto } from "./ferramentas.js";
import { PROMPT_PROVISORIO } from "./prompt.js";

process.env.AWS_PROFILE ??= "desafio";

const agente = new Agent({
  model: new BedrockModel({ region: "us-east-1", modelId: "amazon.nova-pro-v1:0", maxTokens: 800, temperature: 0.3 }),
  systemPrompt: PROMPT_PROVISORIO,
  tools: [buscarProdutos, detalhesDoProduto],
  printer: false,
});

const entrada = readline.createInterface({ input: process.stdin, output: process.stdout });
const perguntas = process.argv.slice(2);
console.log("Agente de compras Pijamoon (protótipo). Escreva 'sair' para terminar.\n");
for (let i = 0; ; i++) {
  const texto = perguntas.length ? perguntas[i] : await entrada.question("você: ");
  if (!texto || texto.trim() === "sair") break;
  if (perguntas.length) console.log(`você: ${texto}`);
  const inicio = Date.now();
  const resultado = await agente.invoke(texto);
  console.log(`agente: ${String(resultado).trim()}\n  (${((Date.now() - inicio) / 1000).toFixed(1)} s)\n`);
}
entrada.close();
