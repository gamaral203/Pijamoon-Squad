/**
 * Protótipo: conversa com o agente de compras pelo terminal, no seu PC.
 * Usa o perfil "desafio" do AWS CLI para chamar o Nova Pro no Bedrock.
 *   npm run conversar
 */
import { Agent, BedrockModel } from "@strands-agents/sdk";
import readline from "node:readline/promises";
import { buscarProdutos, detalhesDoProduto } from "./ferramentas.js";

process.env.AWS_PROFILE ??= "desafio";

// PROVISÓRIO: só para o protótipo funcionar. O prompt final do agente de
// compras será escrito pelo Gabriel (como o da consultora no Desafio 2).
const PROMPT_PROVISORIO = `Você é o agente de compras da Pijamoon, uma loja online de pijamas.
Ajude o cliente a encontrar e escolher pijamas. Use a ferramenta buscar_produtos para procurar no catálogo
e detalhes_do_produto para ver um produto. Use só o que as ferramentas devolvem: nunca invente produto,
preço, tamanho ou link. Responda em português do Brasil, em poucas frases.`;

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
