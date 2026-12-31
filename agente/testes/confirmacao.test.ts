import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type Agent, BeforeToolCallEvent } from "@strands-agents/sdk";
import { esquecerCeps } from "../src/cep.js";
import { confirmouClaramente, travarCompra } from "../src/confirmacao.js";

const fetchReal = globalThis.fetch;
before(() => {
  esquecerCeps();
  globalThis.fetch = (async () => new Response(JSON.stringify({ localidade: "São Paulo", uf: "SP", logradouro: "Praça da Sé", bairro: "Sé" }))) as typeof fetch;
});
after(() => { globalThis.fetch = fetchReal; esquecerCeps(); });

const RESUMO = "Camisola Limonada, M. Total dos produtos: R$ 79,90. Entrega: Praça da Sé, 10, Sé, São Paulo - SP, CEP 01001-000. Pagamento: cartão de crédito. Posso fechar a compra?";
const ENTREGA = { cep: "01001-000", rua: "Praça da Sé", numero: "10", bairro: "Sé", cidade: "São Paulo", estado: "SP" };
const COMPRAR = { name: "finalizar_compra", input: { entrega: ENTREGA, pagamento: "cartao", confirmado: true } };

/** Simula as chamadas de ferramenta de uma mensagem; devolve quais não viraram compra (barradas ou trocadas por um resumo). */
async function chamar(anterior: string, mensagem: string, chamadas: { name: string; input: unknown }[]): Promise<boolean[]> {
  let aoChamar!: (e: { toolUse: unknown; cancel: boolean | string }) => Promise<void>;
  const agente = { addHook: (tipo: unknown, f: typeof aoChamar) => { assert.equal(tipo, BeforeToolCallEvent); aoChamar = f; } };
  travarCompra(agente as unknown as Agent, [{ papel: "assistente", texto: anterior }], mensagem);
  const barradas: boolean[] = [];
  for (const toolUse of structuredClone(chamadas)) {
    const evento = { toolUse, cancel: false as boolean | string };
    await aoChamar(evento);
    barradas.push(evento.cancel !== false || (toolUse.input as { confirmado?: boolean }).confirmado === false);
  }
  return barradas;
}

test("só um sim claro vale como confirmação", () => {
  for (const m of ["sim", "Sim, pode fechar!", "confirmo", "Confirmo a compra", "pode finalizar", "tudo certo, pode comprar"]) assert.ok(confirmouClaramente(m), m);
  for (const m of ["acho que sim, sei lá", "legal", "ok", "hmm", "não", "sim, mas muda pra G", "pode ser", "pode comprar depois?", "sim? quanto é o frete?"]) assert.ok(!confirmouClaramente(m), m);
});

test("compra só passa com resumo na mensagem anterior e sim do cliente", async () => {
  assert.deepEqual(await chamar(RESUMO, "sim, pode fechar", [COMPRAR]), [false]);
  assert.deepEqual(await chamar(RESUMO, "acho que sim, sei lá", [COMPRAR]), [true]);
  assert.deepEqual(await chamar("Preciso do seu endereço e da forma de pagamento.", "sim, CEP 01001-000, pix, pode comprar", [COMPRAR]), [true]);
});

test("um sim vale um pedido, e não vale se a sacola mudou", async () => {
  assert.deepEqual(await chamar(RESUMO, "sim", [COMPRAR, COMPRAR]), [false, true]);
  assert.deepEqual(await chamar(RESUMO, "sim", [{ name: "adicionar_a_sacola", input: {} }, COMPRAR]), [false, true]);
  // endereço ou pagamento diferente do que o cliente leu
  assert.deepEqual(await chamar(RESUMO, "sim", [{ ...COMPRAR, input: { ...COMPRAR.input, entrega: { ...ENTREGA, numero: "1" } } }]), [true]);
  assert.deepEqual(await chamar(RESUMO, "sim", [{ ...COMPRAR, input: { ...COMPRAR.input, pagamento: "pix" } }]), [true]);
  // no Pix, o modelo nunca fecha: só o "já paguei", em fechamento.ts
  assert.deepEqual(await chamar(RESUMO.replace("cartão de crédito", "Pix"), "sim", [{ ...COMPRAR, input: { ...COMPRAR.input, pagamento: "pix" } }]), [true]);
});
