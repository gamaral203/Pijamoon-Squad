import assert from "node:assert/strict";
import { test } from "node:test";
import { acharAcaoFalsa, acharInvencoes, porLinks, respostaSegura } from "../src/conferencia.js";
import type { Produto } from "../src/ferramentas.js";
import { urlLoja } from "../src/loja.js";

const produto = (id: string, nome: string, preco: number): [string, Produto] => [id, { id, nome, preco, categoria: "x", tamanhos: ["M"], descricao: "" }];
const catalogo = new Map([produto("camisola-limonada", "Camisola Limonada", 79.9), produto("pijama-poa-dos-sonhos", "Pijama Poá dos Sonhos", 89.9)]);
const link = (id: string) => `${urlLoja()}/produto/${id}.html`;
const BUSCA = [{ produtos: [{ id: "camisola-limonada" }, { id: "pijama-poa-dos-sonhos" }] }];
const conferir = (resposta: string, resultados: unknown[] = BUSCA, conversa = "") => acharInvencoes(resposta, catalogo, resultados, conversa);

test("resposta com produto, link e preço do catálogo passa", () => {
  assert.deepEqual(conferir(`**[Camisola Limonada](${link("camisola-limonada")})** - R$ 79,90. Tem também o Pijama Poá, por R$89.90.`), []);
  assert.deepEqual(conferir("A Camisola Limonada Tamanho M foi para a sacola."), []);
  assert.deepEqual(conferir(`Pijama e camisola você encontra em ${urlLoja()}.`), []);
});

test("produto inventado é barrado, com ou sem link", () => {
  assert.deepEqual(conferir("Temos a Camisola de Inverno."), ['produto "Camisola de Inverno"']);
  assert.deepEqual(conferir(`Veja [aqui](${link("camisola-de-inverno")}).`), [`link ${link("camisola-de-inverno")}`]);
  assert.equal(conferir("**Pijama Curto** [ver](https://www.pijamoon.com.br/pijama-curto)").length, 2);
});

test("preço só passa se veio do catálogo, das ferramentas ou da conversa", () => {
  assert.deepEqual(conferir("Sai por R$ 69,90."), ["preço R$ 69,90"]);
  assert.deepEqual(conferir("Total dos produtos: R$ 1.159,80", [{ total: 1159.8 }]), []);
  assert.deepEqual(conferir("Até R$ 100,00, tenho duas opções.", [], "ate 100 reais"), []);
});

test("preço de um produto dado a outro é barrado, mas total da sacola passa", () => {
  assert.deepEqual(conferir("1. Camisola Limonada - R$ 89,90\n2. Pijama Poá dos Sonhos - R$ 89,90"), ['preço R$ 89,90 para "Camisola Limonada"']);
  assert.deepEqual(conferir("Camisola Limonada, M. Total dos produtos: R$ 89,90", [{ total: 89.9 }]), []);
});

test("recomendar com link sem ter consultado agora é barrado", () => {
  const resposta = `[Camisola Limonada](${link("camisola-limonada")}) - R$ 79,90`;
  assert.deepEqual(conferir(resposta, []), ['"Camisola Limonada" sem consultar as ferramentas agora']);
  assert.deepEqual(conferir(resposta), []);
});

test("dizer que comprou sem existir pedido é barrado", () => {
  assert.equal(conferir("Sua compra foi finalizada com sucesso!").length, 1);
  assert.deepEqual(conferir("Sua compra foi finalizada!", [{ pedidoId: "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b", total: 79.9 }]), []);
  assert.deepEqual(conferir("Posso finalizar a compra?"), []);
});

test("erro ou mudança na sacola que não aconteceu é barrado", () => {
  assert.match(acharAcaoFalsa("Parece que houve um erro ao tentar remover o item.", [], [])!, /não aconteceu/);
  assert.equal(acharAcaoFalsa("Houve um erro ao remover.", ["remover_da_sacola"], [{ erro: "O item não está na sacola." }]), null);
  assert.match(acharAcaoFalsa("A Camisola Limonada foi removida da sua sacola.", ["ver_sacola"], [{ itens: [] }])!, /não foi feita/);
  assert.equal(acharAcaoFalsa("A Camisola Limonada foi removida da sua sacola.", ["remover_da_sacola"], [{ itens: [] }]), null);
  assert.equal(acharAcaoFalsa("Qual item você quer remover da sacola?", [], []), null);
});

test("resposta segura: não esconde a compra e só lista produto real", () => {
  const busca = { produtos: [{ nome: "Camisola Limonada", preco: 79.9, link: link("camisola-limonada") }] };
  assert.match(respostaSegura([busca, { pedidoId: "abc", status: "RECEBIDO", total: 79.9 }]), /pedido: abc.*R\$ 79,90/);
  assert.match(respostaSegura([busca]), /Camisola Limonada.*R\$ 79,90/s);
  assert.match(respostaSegura([]), /Não consegui confirmar/);
});

test("produto listado sem link ganha o link, uma vez", () => {
  const certo = `Achei:\n- [Camisola Limonada](${link("camisola-limonada")}): R$ 79,90.`;
  assert.equal(porLinks("Achei:\n- **Camisola Limonada**: R$ 79,90.", catalogo), certo);
  assert.equal(porLinks(certo, catalogo), certo);
  assert.equal(porLinks("Sua sacola tem a Camisola Limonada.", catalogo), "Sua sacola tem a Camisola Limonada.");
});
