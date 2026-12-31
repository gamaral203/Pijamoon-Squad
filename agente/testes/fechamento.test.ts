import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { escreverResumo } from "../src/confirmacao.js";
import { avisouPagamento, fecharSeConfirmou, lerResumo } from "../src/fechamento.js";
import { limparCacheCatalogo } from "../src/ferramentas.js";

const ENTREGA = { cep: "44720-000", rua: "Rua Durvalina", numero: "17", complemento: "", bairro: "Centro", cidade: "Miguel Calmon", estado: "BA" };
const RESUMO = escreverResumo({ itens: [{ nome: "Camisola Limonada", tamanho: "M", quantidade: 1, subtotal: 79.9 }], total: 79.9, entrega: ENTREGA, pagamento: "cartao" });
const RESUMO_PIX = RESUMO.replace("cartão de crédito", "Pix");
const PEDIDO = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";

const fetchReal = globalThis.fetch;
let quantidade: number, statusCheckout: number, compras: { entrega: unknown; pagamento: string }[];
beforeEach(() => {
  quantidade = 1;
  statusCheckout = 202;
  compras = [];
  limparCacheCatalogo();
  globalThis.fetch = (async (url: string, opcoes?: RequestInit) => {
    const rota = new URL(String(url)).pathname;
    if (rota === "/api/products") return Response.json([{ id: "camisola-limonada", nome: "Camisola Limonada", preco: 79.9, categoria: "camisola", tamanhos: ["M"], descricao: "" }]);
    if (rota === "/api/cart") return Response.json({ itens: [{ produtoId: "camisola-limonada", tamanho: "M", quantidade }] });
    compras.push(JSON.parse(String(opcoes?.body)));
    return Response.json({ pedidoId: PEDIDO, status: "RECEBIDO", total: 79.9 }, { status: statusCheckout });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = fetchReal; });
const responder = (mensagem: string, anterior = RESUMO) => fecharSeConfirmou([{ papel: "assistente", texto: anterior }], mensagem, "token");

test("lê de volta o que o resumo mostrou, com e sem complemento", () => {
  assert.deepEqual(lerResumo(RESUMO_PIX), { entrega: ENTREGA, pagamento: "pix" });
  const comApto = escreverResumo({ itens: [], total: 0, entrega: { ...ENTREGA, complemento: "apto 12" }, pagamento: "cartao" });
  assert.deepEqual(lerResumo(comApto), { entrega: { ...ENTREGA, complemento: "apto 12" }, pagamento: "cartao" });
  assert.equal(lerResumo("Total: R$ 79,90, Pix. Pode confirmar?"), null);
});

test("sim ao resumo fecha uma compra só, com os dados que o cliente leu", async () => {
  assert.match((await responder("sim"))!, new RegExp(PEDIDO));
  assert.equal(compras.length, 1);
  assert.deepEqual(compras[0]!.entrega, ENTREGA);
});

test("dúvida, mudança ou falta de resumo não compram", async () => {
  assert.equal(await responder("acho que sim, sei lá"), null);
  assert.equal(await responder("sim, mas muda pra G"), null);
  assert.equal(await responder("sim", "Quer que eu coloque na sacola?"), null);
  assert.equal(compras.length, 0);
});

test("sacola mudou depois do resumo: mostra o novo e não compra", async () => {
  quantidade = 2;
  assert.match((await responder("sim"))!, /sacola mudou.*2x Camisola Limonada/s);
  assert.equal(compras.length, 0);
});

test("loja falhou no checkout: não repete nem diz que comprou", async () => {
  statusCheckout = 500;
  assert.match((await responder("sim"))!, /Meus pedidos/);
  assert.equal(compras.length, 1);
});

/* ---------- Pix simulado ---------- */

const falar = (historico: string[], mensagem: string) => fecharSeConfirmou(historico.map((texto, i) => ({ papel: i % 2 ? "cliente" : "assistente", texto })), mensagem, "token");

test("no Pix, o sim mostra o código e só o já paguei cria o pedido, uma vez", async () => {
  const pix = (await falar([RESUMO_PIX], "sim"))!;
  assert.match(pix, /PIX-SIMULADO-[0-9A-F]{8}/);
  assert.equal(compras.length, 0);
  assert.match((await falar([RESUMO_PIX, "sim", pix], "sim"))!, /esperando o pagamento/);
  assert.equal(compras.length, 0);

  // com uma pergunta no meio, o Pix continua valendo
  const feita = (await falar([pix, "qual o prazo?", "De 3 a 10 dias úteis."], "Já paguei"))!;
  assert.match(feita, new RegExp(PEDIDO));
  assert.equal(compras.length, 1);
  assert.deepEqual(compras[0], { ...compras[0], entrega: ENTREGA, pagamento: "pix" });

  // já fechado, ou trocado por outro resumo: não compra de novo
  assert.equal(await falar([pix, "Já paguei", feita], "Já paguei"), null);
  assert.equal(await falar([pix, "quero cartão", RESUMO], "Já paguei"), null);
  assert.equal(compras.length, 1);
});

test("sacola mudou depois do Pix: não cria o pedido", async () => {
  const pix = (await falar([RESUMO_PIX], "sim"))!;
  quantidade = 2;
  assert.match((await falar([pix], "Já paguei"))!, /não vale mais.*2x Camisola Limonada/s);
  assert.equal(compras.length, 0);
});

test("só um aviso claro vale como pagamento", async () => {
  for (const m of ["Já paguei", "paguei!", "pronto, fiz o pix", "pagamento feito", "já paguei, pode fechar o pedido"]) assert.ok(avisouPagamento(m), m);
  for (const m of ["ainda não paguei", "como eu pago?", "acho que paguei", "quando paguei?", "sim", "pix"]) assert.ok(!avisouPagamento(m), m);
  assert.equal(await falar([RESUMO_PIX], "já paguei"), null);
});
