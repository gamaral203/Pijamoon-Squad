import assert from "node:assert/strict";
import { test } from "node:test";
import { type Agent, BeforeToolCallEvent } from "@strands-agents/sdk";
import { confirmouClaramente, travarCompra } from "../src/confirmacao.js";

const RESUMO = "Camisola Limonada, M. Total dos produtos: R$ 79,90. CEP 01001-000, Rua das Flores, 10. Pagamento: Pix. Posso fechar a compra?";
const COMPRAR = { name: "finalizar_compra", input: { confirmado: true } };

/** Simula as chamadas de ferramenta de uma mensagem; devolve quais foram barradas. */
function chamar(anterior: string, mensagem: string, chamadas: { name: string; input: unknown }[]): boolean[] {
  let aoChamar!: (e: { toolUse: unknown; cancel: boolean | string }) => void;
  const agente = { addHook: (tipo: unknown, f: typeof aoChamar) => { assert.equal(tipo, BeforeToolCallEvent); aoChamar = f; } };
  travarCompra(agente as unknown as Agent, [{ papel: "assistente", texto: anterior }], mensagem);
  return chamadas.map((toolUse) => {
    const evento = { toolUse, cancel: false as boolean | string };
    aoChamar(evento);
    return evento.cancel !== false;
  });
}

test("só um sim claro vale como confirmação", () => {
  for (const m of ["sim", "Sim, pode fechar!", "confirmo", "Confirmo a compra", "pode finalizar", "tudo certo, pode comprar"]) assert.ok(confirmouClaramente(m), m);
  for (const m of ["acho que sim, sei lá", "legal", "ok", "hmm", "não", "sim, mas muda pra G", "pode ser", "pode comprar depois?", "sim? quanto é o frete?"]) assert.ok(!confirmouClaramente(m), m);
});

test("compra só passa com resumo na mensagem anterior e sim do cliente", () => {
  assert.deepEqual(chamar(RESUMO, "sim, pode fechar", [COMPRAR]), [false]);
  assert.deepEqual(chamar(RESUMO, "acho que sim, sei lá", [COMPRAR]), [true]);
  assert.deepEqual(chamar("Preciso do seu endereço e da forma de pagamento.", "sim, CEP 01001-000, pix, pode comprar", [COMPRAR]), [true]);
});

test("um sim vale um pedido, e não vale se a sacola mudou", () => {
  assert.deepEqual(chamar(RESUMO, "sim", [COMPRAR, COMPRAR]), [false, true]);
  assert.deepEqual(chamar(RESUMO, "sim", [{ name: "adicionar_a_sacola", input: {} }, COMPRAR]), [false, true]);
  assert.deepEqual(chamar("oi", "quero comprar", [{ name: "finalizar_compra", input: { confirmado: false } }]), [false]);
});
