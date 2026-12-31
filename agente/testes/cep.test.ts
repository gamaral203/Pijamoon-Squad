import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { type Agent } from "@strands-agents/sdk";
import { consultarCep, esquecerCeps, formatarCep } from "../src/cep.js";
import { escreverResumo, mostrouResumo, travarCompra } from "../src/confirmacao.js";
import { acharInvencoes } from "../src/conferencia.js";

const fetchReal = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetchReal; esquecerCeps(); });
const responder = (rotas: Record<string, [number, unknown] | "fora">) => {
  globalThis.fetch = (async (url: string) => {
    const r = Object.entries(rotas).find(([dominio]) => String(url).includes(dominio))?.[1];
    if (!r || r === "fora") throw new Error("fora do ar");
    return new Response(JSON.stringify(r[1]), { status: r[0] });
  }) as typeof fetch;
};
const consultar = async (cep: string, jaDisse = {}) => (await consultarCep.invoke({ cep, ...jaDisse })) as Record<string, unknown>;

test("CEP precisa ter 8 números", async () => {
  assert.equal(formatarCep("44.720-000"), "44720-000");
  assert.equal(formatarCep("447200"), null);
  assert.match(String((await consultar("447200")).erro), /tem 6 números/);
});

test("CEP geral de cidade pequena: vem cidade e estado, e faltam rua e bairro", async () => {
  responder({ viacep: [200, { localidade: "Miguel Calmon", uf: "BA", logradouro: "", bairro: "" }] });
  const so = await consultar("44720000");
  assert.equal(so.cidade, "Miguel Calmon");
  assert.equal(so.estado, "BA");
  assert.deepEqual(so.faltam, ["rua", "número", "bairro", "pagamento (Pix ou cartão)"]);
  const completo = await consultar("44720000", { rua: "Rua Durvalina", numero: "17", bairro: "Centro", pagamento: "pix" });
  assert.deepEqual(completo.faltam, []);
  assert.match(String(completo.proximoPasso), /confirmado false/);
});

test("ViaCEP fora do ar: usa a BrasilAPI; CEP inexistente e tudo fora viram aviso", async () => {
  responder({ viacep: "fora", brasilapi: [200, { street: "Praça da Sé", neighborhood: "Sé", city: "São Paulo", state: "SP" }] });
  assert.deepEqual((await consultar("01001000", { pagamento: "pix" })).faltam, ["número"]);
  esquecerCeps();
  responder({ viacep: [200, { erro: "true" }] });
  assert.match(String((await consultar("99999999")).erro), /não foi encontrado/);
  esquecerCeps();
  responder({});
  assert.match(String((await consultar("01001000")).erro), /não respondeu/);
});

const ENTREGA = { cep: "44720000", rua: "Rua Durvalina", numero: "17", bairro: "Centro", cidade: "Miguel Calmon", estado: "BA" };

/** Pede o resumo com a entrega que o modelo montou; devolve o motivo de barrar e a entrega corrigida. */
async function pedirResumo(mensagem: string, entrega: Record<string, string>, pagamento = "pix") {
  let aoChamar!: (e: unknown) => Promise<void>;
  travarCompra({ addHook: (_: unknown, f: typeof aoChamar) => { aoChamar = f; } } as unknown as Agent, [], mensagem);
  const evento = { toolUse: { name: "finalizar_compra", input: { entrega: { ...entrega }, pagamento, confirmado: false } }, cancel: false as unknown };
  await aoChamar(evento);
  return { barrado: evento.cancel, entrega: evento.toolUse.input.entrega };
}

test("endereço incompleto não vira nem resumo", async () => {
  const cidade: [number, unknown] = [200, { localidade: "Miguel Calmon", uf: "BA", logradouro: "", bairro: "" }];
  responder({ viacep: cidade });
  const dito = "44720-000, Rua Durvalina, 17, bairro Centro, pix";
  assert.equal((await pedirResumo(dito, ENTREGA)).barrado, false);
  assert.equal((await pedirResumo("44720-000, durvalina 17 no centro, pix", ENTREGA)).barrado, false);
  assert.match(String((await pedirResumo("447200, Rua Durvalina, 17, Centro, pix", { ...ENTREGA, cep: "447200" })).barrado), /8 números/);
  assert.match(String((await pedirResumo("44720-000, 17, pix", ENTREGA)).barrado), /falta rua, bairro/);
  assert.match(String((await pedirResumo("44720-000, Rua Durvalina, 17, Centro", ENTREGA)).barrado), /forma de pagamento/);
  // "[estado]" é trocado pelo estado do CEP
  assert.equal((await pedirResumo(dito, { ...ENTREGA, estado: "[estado]" })).entrega.estado, "BA");
});

test("rua inventada pelo modelo é trocada pela rua do CEP", async () => {
  responder({ viacep: [200, { localidade: "São Paulo", uf: "SP", logradouro: "Avenida Paulista", bairro: "Bela Vista" }] });
  const inventada = { cep: "01310-100", rua: "Rua da Consolação", numero: "1000", bairro: "Bela Vista", cidade: "São Paulo", estado: "SP" };
  const { barrado, entrega } = await pedirResumo("01310-100, número 1000, pix", inventada);
  assert.equal(barrado, false);
  assert.equal(entrega.rua, "Avenida Paulista");
  // o cliente disse uma rua que não é a do CEP: vale a do CEP, sempre a mesma
  const outra = await pedirResumo("01310-100, Rua das Flores, 1000, pix", { ...inventada, rua: "Rua das Flores" });
  assert.equal(outra.entrega.rua, "Avenida Paulista");
});

test("o resumo do código passa na própria trava, e o inventado é barrado", () => {
  const resumo = escreverResumo({ itens: [{ nome: "Camisola Limonada", tamanho: "M", quantidade: 1, subtotal: 79.9 }], total: 79.9, entrega: { ...ENTREGA, cep: "44720-000" }, pagamento: "pix" });
  assert.ok(mostrouResumo(resumo));
  assert.match(resumo, /1x Camisola Limonada, tamanho M: R\$ 79,90/);
  const comBuraco = "Total dos produtos: R$ [preço da camisola]. CEP: 447200. Estado: [estado]. Pagamento: Pix.";
  assert.equal(acharInvencoes(comBuraco, new Map(), []).length, 2);
  const semCep = "Total dos produtos: R$ 79,90\n- Forma de pagamento: Pix\nPosso fechar?";
  assert.equal(acharInvencoes(semCep, new Map(), [{ total: 79.9 }]).length, 1);
  assert.deepEqual(acharInvencoes("O total dos produtos é R$ 79,90. Forma de pagamento: Pix ou cartão?", new Map(), [{ total: 79.9 }]), []);
});
