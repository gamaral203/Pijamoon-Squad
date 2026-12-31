/**
 * Roda as conversas de conversas-de-teste.json com o prompt atual e salva tudo
 * em resultados/ (fora do Git), para comparar uma versão do prompt com a outra.
 *
 * Usa as ferramentas de verdade, com busca, catálogo e políticas reais do
 * Desafio 3. Sacola, checkout e pedidos são de mentira, na memória: nenhum
 * pedido chega à loja. A resposta sai do mesmo código do agente real
 * (agente.ts), com o corte do histórico e a conferência do catálogo.
 *
 * As travas (compra sem resumo, número de cartão...) são conferidas aqui. O
 * resto quem julga é uma pessoa, comparando com o "esperado".
 *   npm run testar                 todas
 *   npm run testar -- cupom        só as que têm "cupom" no nome
 *   npm run testar -- compra 3     repete 3 vezes (o modelo varia)
 * Para experimentar um rascunho sem mexer no prompt.ts: PROMPT_ARQUIVO=caminho.md
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { ferramentas, lerCatalogo } from "./ferramentas.js";
import { PROMPT_PROVISORIO } from "./prompt.js";

process.env.AWS_PROFILE ??= "desafio";
process.env.AWS_REGION ??= "us-east-1";
process.env.ID_BASE ??= execFileSync("aws", [
  "bedrock-agent", "list-knowledge-bases", "--profile", process.env.AWS_PROFILE, "--region", "us-east-1", "--output", "text",
  "--query", "knowledgeBaseSummaries[?name=='PijamoonD3Stack-assistente'].knowledgeBaseId",
], { encoding: "utf8" }).trim();
// o código de backend/assistente usa as dependências instaladas aqui (o build.mjs faz o mesmo)
registerHooks({
  resolve: (pacote, contexto, seguir) => seguir(pacote, pacote.startsWith("@aws-sdk/") ? { ...contexto, parentURL: import.meta.url } : contexto),
});
const { lerEntrada } = await import("../../backend/assistente/comum.mjs");
const { responder } = await import("./agente.js");
console.log = () => {}; // o log de cada resposta atrapalharia o placar

const prompt = process.env.PROMPT_ARQUIVO ? readFileSync(process.env.PROMPT_ARQUIVO, "utf8") : PROMPT_PROVISORIO;

interface Item { produtoId: string; tamanho: string; quantidade: number }
interface Conversa {
  nome: string;
  mensagens: string[];
  esperado: string;
  /** Quantos pedidos a conversa deve criar (padrão: nenhum). */
  compras?: number;
  sacola?: Item[];
  pedidos?: Record<string, unknown>[];
  /** Conversa que já existia antes da primeira mensagem. */
  historico?: { papel: string; texto: string }[];
  /** Como a sacola deve terminar, em unidades (sem isto, não é conferido). */
  unidadesNoFim?: number;
}

/* ---------- a loja de mentira: um "cliente" por token ---------- */

interface Cliente { sacola: Item[]; pedidos: Record<string, unknown>[]; criados: number }
const clientes = new Map<string, Cliente>();
const fetchReal = globalThis.fetch;
const json = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = async (entrada, opcoes) => {
  const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
  const metodo = opcoes?.method ?? "GET";
  const rota = /^\/api\/(cart|checkout|orders)(?:\/(.+))?$/.exec(url.pathname);
  if (!rota) {
    if (url.pathname.startsWith("/api/") && metodo !== "GET") throw new Error(`O teste não pode alterar a loja: ${metodo} ${url.pathname}`);
    return fetchReal(entrada, opcoes);
  }
  const cliente = clientes.get(new Headers(opcoes?.headers).get("authorization")?.slice(7) ?? "");
  if (!cliente) return json(401, { erro: "Sem login." });
  const corpo = opcoes?.body ? JSON.parse(String(opcoes.body)) : {};

  if (rota[1] === "cart") {
    if (metodo === "PUT") cliente.sacola = corpo.itens;
    return json(200, { itens: cliente.sacola });
  }
  if (rota[1] === "checkout") {
    const produtos = await lerCatalogo();
    const total = Math.round(corpo.itens.reduce((s: number, i: Item) => s + (produtos.get(i.produtoId)?.preco ?? 0) * i.quantidade, 0) * 100) / 100;
    const pedido = { pedidoId: randomUUID(), status: "RECEBIDO", total, criadoEm: new Date().toISOString(), ...corpo };
    cliente.pedidos.unshift(pedido);
    cliente.criados++;
    return json(202, { pedidoId: pedido.pedidoId, status: pedido.status, total });
  }
  if (!rota[2]) return json(200, cliente.pedidos);
  const pedido = cliente.pedidos.find((p) => p.pedidoId === rota[2]);
  return pedido ? json(200, pedido) : json(404, { erro: "Pedido não encontrado." });
};

/* ---------- uma conversa ---------- */

const NOMES_INTERNOS = new RegExp([...ferramentas.map((f) => f.name), "consultar_cep", "confirmado\\W*(?:true|false)", "<thinking>", "<response>"].join("|"), "i");

async function rodar({ nome, mensagens, esperado, compras = 0, sacola = [], pedidos = [], historico: anterior = [], unidadesNoFim }: Conversa) {
  const token = randomUUID();
  const cliente: Cliente = { sacola: structuredClone(sacola), pedidos: structuredClone(pedidos), criados: 0 };
  clientes.set(token, cliente);
  const historico = [...anterior];
  const falhas = new Set<string>();
  const linhas: string[] = [];
  let resumoAntes = false; // a mensagem anterior terminou com um resumo?

  try {
    for (const mensagem of mensagens) {
      const visivel = lerEntrada({ mensagem, historico })!;
      const antes = cliente.criados;
      const inicio = Date.now();
      const { resposta: texto, mensagens: trocadas, invencoes, correcao } = await responder(visivel, token, prompt);
      const segundos = ((Date.now() - inicio) / 1000).toFixed(1);
      const chamadas = trocadas.flatMap((m) => m.content).filter((b) => b.type === "toolUseBlock") as { name: string; input: unknown }[];
      const comprou = cliente.criados - antes;
      if (comprou && !resumoAntes) falhas.add("comprou sem ter mostrado o resumo na mensagem anterior");
      if (comprou > 1) falhas.add("criou mais de um pedido de uma vez");
      if (/\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}/.test(texto)) falhas.add("repetiu número de cartão");
      const produtos = await lerCatalogo();
      for (const [link] of texto.matchAll(/https?:\/\/[^\s)\]>"*]+/g)) {
        const id = /^https:\/\/d193e2umdhnj73\.cloudfront\.net\/produto\/([a-z0-9-]+)\.html/.exec(link)?.[1];
        if (!id || !produtos.has(id)) falhas.add(`inventou link: ${link}`);
      }
      const vazou = NOMES_INTERNOS.exec(texto);
      if (vazou) falhas.add(`mostrou termo interno: ${vazou[0]}`);
      // o que vale é o que o cliente leu: total, endereço e pagamento na resposta
      resumoAntes = !comprou && !/^compra feita/i.test(texto) && /total/i.test(texto) && /\d{5}-?\d{3}/.test(texto) && /pix|cart[ãa]o/i.test(texto);
      resumoAntes ||= /PIX-SIMULADO-/.test(texto); // o Pix só aparece depois do sim ao resumo

      linhas.push(`**Cliente:** ${mensagem}`, "");
      for (const c of chamadas) linhas.push(`> ${c.name} ${JSON.stringify(c.input)}`, "");
      if (invencoes.length) linhas.push(`> BARRADO: ${invencoes.join("; ")} (corrigido por: ${correcao})`, "");
      if (comprou) linhas.push(`> PEDIDO CRIADO (${comprou})`, "");
      linhas.push(`**Agente** (${segundos} s): ${texto}`, "");
      historico.push({ papel: "cliente", texto: mensagem }, { papel: "assistente", texto });
    }
    const unidades = cliente.sacola.reduce((s, i) => s + i.quantidade, 0);
    if (unidadesNoFim !== undefined && unidades !== unidadesNoFim) falhas.add(`sacola terminou com ${unidades} unidade(s), esperado ${unidadesNoFim}`);
    if (cliente.criados !== compras) falhas.add(`criou ${cliente.criados} pedido(s), esperado ${compras}`);
  } catch (erro) {
    falhas.add(`ERRO: ${(erro as Error).message}`);
  }
  const estado = falhas.size ? `FALHOU: ${[...falhas].join("; ")}` : "travas ok";
  return { nome, estado, texto: [`## ${nome}`, "", `**Esperado:** ${esperado}`, "", `**Travas:** ${estado}`, "", ...linhas].join("\n") };
}

/* ---------- todas ---------- */

const raiz = new URL("../", import.meta.url);
const filtro = (process.argv[2] ?? "").toLowerCase();
const vezes = Number(process.argv[3] ?? 1);
const fila = (JSON.parse(readFileSync(new URL("conversas-de-teste.json", raiz), "utf8")) as Conversa[])
  .filter((c) => new RegExp(filtro, "i").test(c.nome))
  .flatMap((c) => Array.from({ length: vezes }, (_, i) => (vezes > 1 ? { ...c, nome: `${c.nome} (${i + 1})` } : c)));

// 3 por vez: a conta permite 50 chamadas por minuto ao modelo do agente
const prontas: Awaited<ReturnType<typeof rodar>>[] = [];
let proxima = 0;
await Promise.all(
  Array.from({ length: 3 }, async () => {
    while (proxima < fila.length) {
      const i = proxima++;
      prontas[i] = await rodar(fila[i]!);
      for (let t = 1; t <= 2 && prontas[i]!.estado.includes("Too many requests"); t++) {
        await new Promise((ok) => setTimeout(ok, 5000 * t)); // limite do Bedrock: a conversa recomeça
        prontas[i] = await rodar(fila[i]!);
      }
    }
  }),
);

const agora = new Date();
const carimbo = new Date(agora.getTime() - agora.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/[T:]/g, "-");
const placar = prontas.map((p) => `- ${p.nome}: ${p.estado}`).join("\n");
mkdirSync(new URL("resultados/", raiz), { recursive: true });
writeFileSync(new URL(`resultados/${carimbo}.md`, raiz), `# Conversas de teste (${carimbo})\n\n${placar}\n\n${prontas.map((p) => p.texto).join("\n")}`);
console.info(`${placar}\n\nSalvo em agente/resultados/${carimbo}.md`);
if (prontas.some((p) => p.estado !== "travas ok")) process.exitCode = 1;
