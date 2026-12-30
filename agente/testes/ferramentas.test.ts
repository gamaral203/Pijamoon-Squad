/**
 * Testes locais das ferramentas do agente de compras usando `node:test` e
 * um servidor HTTP local simulando as APIs da loja (sem depender da AWS).
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";
import type { ToolContext } from "@strands-agents/sdk";
import {
  adicionarASacola,
  alterarQuantidadeSacola,
  consultarPedido,
  ferramentas,
  finalizarCompra,
  limparCacheCatalogo,
  listarPedidos,
  removerDaSacola,
  verSacola,
} from "../src/ferramentas.js";
import { ErroLoja } from "../src/loja.js";

const TOKEN = "cabecalho.id-token-teste.assinatura";
const PEDIDO_ID = "123e4567-e89b-12d3-a456-426614174000";

const CATALOGO_FALSO = [
  {
    id: "camisola-limonada",
    nome: "Camisola Limonada",
    preco: 79.9,
    categoria: "camisola",
    tamanhos: ["P", "M", "G", "GG"],
    descricao: "Camisola de alcinha fresquinha.",
    imagem: "img/produtos/CAMISOLA1.jpg",
  },
  {
    id: "pijama-margaridas-da-noite",
    nome: "Pijama Margaridas da Noite",
    preco: 119.9,
    categoria: "calça",
    tamanhos: ["P", "M", "G", "GG"],
    descricao: "Camisa de botão e calça comprida.",
    imagem: "img/produtos/DECALCA3.jpg",
  },
  // Produtos extras para validar o limite de 20 itens distintos na sacola
  ...Array.from({ length: 20 }, (_, i) => ({
    id: `pijama-extra-${i + 1}`,
    nome: `Pijama Extra ${i + 1}`,
    preco: 50,
    categoria: "alcinha",
    tamanhos: ["P", "M", "G", "GG"],
    descricao: "Produto auxiliar de teste.",
    imagem: "img/produtos/ALCINHA1.jpg",
  })),
];

const ENTREGA_VALIDA = {
  cep: "01001-000",
  rua: "Praça da Sé",
  numero: "100",
  complemento: "Apto 12",
  bairro: "Sé",
  cidade: "São Paulo",
  estado: "SP",
};

interface Chamada {
  metodo: string;
  url: string;
  autorizacao?: string;
  corpo: unknown;
}

interface ItemCarrinho {
  produtoId: string;
  tamanho: string;
  quantidade: number;
}

const contextoComToken = (token: string | null = TOKEN): ToolContext =>
  ({ invocationState: token === null ? {} : { token } }) as unknown as ToolContext;

let servidor: http.Server;
let urlBase = "";
let chamadas: Chamada[] = [];
let sacolaServidor: ItemCarrinho[] = [];
let pedidosServidor: Record<string, Record<string, unknown>> = {};
let statusCheckout = 202;

before(async () => {
  servidor = http.createServer(async (req, res) => {
    const partes: Buffer[] = [];
    for await (const parte of req) partes.push(parte as Buffer);
    const bruto = Buffer.concat(partes).toString("utf8");
    const corpo = bruto ? JSON.parse(bruto) : undefined;
    const url = req.url ?? "";

    chamadas.push({
      metodo: req.method ?? "",
      url,
      autorizacao: req.headers.authorization,
      corpo,
    });

    const responder = (status: number, dados: unknown) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(dados));
    };

    if (req.method === "GET" && url === "/api/products") {
      return responder(200, CATALOGO_FALSO);
    }

    // Rotas privadas exigem Bearer token
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return responder(401, { erro: "Não autorizado." });
    }

    if (req.method === "GET" && url === "/api/cart") {
      return responder(200, { itens: sacolaServidor, atualizadoEm: "2026-12-30T14:00:00.000Z" });
    }

    if (req.method === "PUT" && url === "/api/cart") {
      const dados = corpo as { itens?: ItemCarrinho[] };
      sacolaServidor = (dados.itens ?? []).map((i) => ({ ...i }));
      return responder(200, { itens: sacolaServidor, atualizadoEm: "2026-12-30T14:05:00.000Z" });
    }

    if (req.method === "POST" && url === "/api/checkout") {
      if (statusCheckout !== 202) {
        return responder(statusCheckout, { erro: "Falha simulada no checkout." });
      }
      const dados = corpo as { itens: ItemCarrinho[] };
      const total =
        Math.round(
          dados.itens.reduce((soma, item) => {
            const p = CATALOGO_FALSO.find((x) => x.id === item.produtoId);
            return soma + (p?.preco ?? 0) * item.quantidade;
          }, 0) * 100,
        ) / 100;
      return responder(202, { pedidoId: PEDIDO_ID, status: "RECEBIDO", total });
    }

    if (req.method === "GET" && url === "/api/orders") {
      return responder(200, Object.values(pedidosServidor));
    }

    if (req.method === "GET" && url.startsWith("/api/orders/")) {
      const id = url.slice("/api/orders/".length);
      const pedido = pedidosServidor[id];
      if (!pedido) return responder(404, { erro: "Pedido não encontrado (ou ainda em processamento)." });
      return responder(200, pedido);
    }

    return responder(404, { erro: "Rota não encontrada." });
  });

  servidor.listen(0, "127.0.0.1");
  await once(servidor, "listening");
  const endereco = servidor.address() as AddressInfo;
  urlBase = `http://127.0.0.1:${endereco.port}`;
  process.env.URL_LOJA = urlBase;
});

after(async () => {
  servidor.closeAllConnections();
  servidor.close();
  await once(servidor, "close");
});

beforeEach(() => {
  chamadas = [];
  sacolaServidor = [];
  pedidosServidor = {};
  statusCheckout = 202;
  limparCacheCatalogo();
});

describe("exportação e contrato de segurança das ferramentas", () => {
  test("exporta todas as ferramentas públicas e privadas no array ferramentas", () => {
    const nomes = ferramentas.map((f) => f.name);
    assert.deepEqual(nomes, [
      "buscar_produtos",
      "detalhes_do_produto",
      "consultar_politicas",
      "ver_sacola",
      "adicionar_a_sacola",
      "alterar_quantidade_sacola",
      "remover_da_sacola",
      "finalizar_compra",
      "listar_pedidos",
      "consultar_pedido",
    ]);
  });

  test("nenhuma ferramenta expõe token ou clienteId no inputSchema", () => {
    for (const f of ferramentas) {
      const schemaTexto = JSON.stringify(f.toolSpec.inputSchema ?? {});
      assert.doesNotMatch(schemaTexto, /"token"|"clienteId"|"authorization"/i);
    }
  });

  test("recusa execução sem token em invocationState sem chamar a API", async () => {
    await assert.rejects(
      () => verSacola.invoke({}, contextoComToken(null)),
      (erro: unknown) => erro instanceof ErroLoja && erro.status === 401 && /Sem login/i.test(erro.message),
    );
    await assert.rejects(
      () => verSacola.invoke({}, undefined),
      (erro: unknown) => erro instanceof ErroLoja && erro.status === 401 && /Sem login/i.test(erro.message),
    );
    assert.equal(chamadas.length, 0);
  });
});

describe("ferramentas de sacola", () => {
  test("ver_sacola enriquece os itens com nome, preço, imagem, subtotal e total", async () => {
    sacolaServidor = [
      { produtoId: "camisola-limonada", tamanho: "M", quantidade: 2 },
      { produtoId: "pijama-margaridas-da-noite", tamanho: "G", quantidade: 1 },
    ];

    const resultado = await verSacola.invoke({}, contextoComToken());

    assert.equal(resultado.total, 279.7);
    assert.deepEqual(resultado.itens, [
      {
        produtoId: "camisola-limonada",
        nome: "Camisola Limonada",
        tamanho: "M",
        quantidade: 2,
        preco: 79.9,
        imagem: `${urlBase}/img/produtos/CAMISOLA1.jpg`,
        subtotal: 159.8,
      },
      {
        produtoId: "pijama-margaridas-da-noite",
        nome: "Pijama Margaridas da Noite",
        tamanho: "G",
        quantidade: 1,
        preco: 119.9,
        imagem: `${urlBase}/img/produtos/DECALCA3.jpg`,
        subtotal: 119.9,
      },
    ]);
    const getCart = chamadas.find((c) => c.metodo === "GET" && c.url === "/api/cart");
    assert.equal(getCart?.autorizacao, `Bearer ${TOKEN}`);
  });

  test("adicionar_a_sacola adiciona item novo e mescla quando produtoId + tamanho já existem", async () => {
    const primeira = await adicionarASacola.invoke(
      { produtoId: "camisola-limonada", tamanho: "m", quantidade: 2 },
      contextoComToken(),
    );
    assert.ok(!("erro" in primeira));
    assert.equal(primeira.itens.length, 1);
    assert.equal(primeira.itens[0].tamanho, "M");
    assert.equal(primeira.itens[0].quantidade, 2);
    assert.equal(primeira.total, 159.8);

    const segunda = await adicionarASacola.invoke(
      { produtoId: "camisola-limonada", tamanho: "M", quantidade: 3 },
      contextoComToken(),
    );
    assert.ok(!("erro" in segunda));
    assert.equal(segunda.itens.length, 1);
    assert.equal(segunda.itens[0].quantidade, 5);
    assert.equal(segunda.total, 399.5);
  });

  test("adicionar_a_sacola bloqueia produto/tamanho inválidos, limite de 10 unidades e limite de 20 itens", async () => {
    const inexistente = await adicionarASacola.invoke(
      { produtoId: "nao-existe", tamanho: "M", quantidade: 1 },
      contextoComToken(),
    );
    assert.ok("erro" in inexistente);

    const tamanhoInvalido = await adicionarASacola.invoke(
      { produtoId: "camisola-limonada", tamanho: "XXL", quantidade: 1 },
      contextoComToken(),
    );
    assert.ok("erro" in tamanhoInvalido);

    sacolaServidor = [{ produtoId: "camisola-limonada", tamanho: "M", quantidade: 8 }];
    const acimaDeDez = await adicionarASacola.invoke(
      { produtoId: "camisola-limonada", tamanho: "M", quantidade: 3 },
      contextoComToken(),
    );
    assert.ok("erro" in acimaDeDez);

    sacolaServidor = Array.from({ length: 20 }, (_, i) => ({
      produtoId: `pijama-extra-${i + 1}`,
      tamanho: "M",
      quantidade: 1,
    }));
    const acimaDeVinte = await adicionarASacola.invoke(
      { produtoId: "camisola-limonada", tamanho: "M", quantidade: 1 },
      contextoComToken(),
    );
    assert.ok("erro" in acimaDeVinte);

    assert.equal(
      chamadas.filter((c) => c.metodo === "PUT" && c.url === "/api/cart").length,
      0,
      "nenhuma validação reprovada deve chamar PUT /api/cart",
    );
  });

  test("alterar_quantidade_sacola atualiza quantidade e remove quando quantidade === 0", async () => {
    sacolaServidor = [
      { produtoId: "camisola-limonada", tamanho: "M", quantidade: 2 },
      { produtoId: "pijama-margaridas-da-noite", tamanho: "G", quantidade: 1 },
    ];

    const atualizado = await alterarQuantidadeSacola.invoke(
      { produtoId: "camisola-limonada", tamanho: "M", quantidade: 4 },
      contextoComToken(),
    );
    assert.ok(!("erro" in atualizado));
    assert.equal(atualizado.itens[0].quantidade, 4);
    assert.equal(atualizado.itens[0].subtotal, 319.6);
    assert.equal(atualizado.total, 439.5);

    const removido = await alterarQuantidadeSacola.invoke(
      { produtoId: "camisola-limonada", tamanho: "M", quantidade: 0 },
      contextoComToken(),
    );
    assert.ok(!("erro" in removido));
    assert.equal(removido.itens.length, 1);
    assert.equal(removido.itens[0].produtoId, "pijama-margaridas-da-noite");
    assert.equal(removido.total, 119.9);
  });

  test("remover_da_sacola remove item existente e retorna erro se não estiver na sacola", async () => {
    sacolaServidor = [{ produtoId: "camisola-limonada", tamanho: "P", quantidade: 1 }];

    const removido = await removerDaSacola.invoke(
      { produtoId: "camisola-limonada", tamanho: "P" },
      contextoComToken(),
    );
    assert.ok(!("erro" in removido));
    assert.deepEqual(removido.itens, []);
    assert.equal(removido.total, 0);

    const naoEncontrado = await removerDaSacola.invoke(
      { produtoId: "camisola-limonada", tamanho: "P" },
      contextoComToken(),
    );
    assert.ok("erro" in naoEncontrado);
  });
});

describe("checkout com trava de confirmação", () => {
  test("finalizar_compra com confirmado=false (ou omitido) NÃO chama POST /api/checkout e devolve resumo", async () => {
    sacolaServidor = [{ produtoId: "camisola-limonada", tamanho: "M", quantidade: 2 }];

    const comFalse = await finalizarCompra.invoke(
      { entrega: ENTREGA_VALIDA, pagamento: "pix", confirmado: false },
      contextoComToken(),
    );
    assert.ok("aguardandoConfirmacao" in comFalse);
    assert.equal(comFalse.aguardandoConfirmacao, true);
    assert.equal(comFalse.resumo.total, 159.8);
    assert.equal(comFalse.resumo.pagamento, "pix");
    assert.deepEqual(comFalse.resumo.entrega, ENTREGA_VALIDA);
    assert.equal(comFalse.resumo.itens[0].nome, "Camisola Limonada");
    assert.equal(comFalse.resumo.itens[0].preco, 79.9);

    // Também testa o default (confirmado omitido)
    const semConfirmado = await finalizarCompra.invoke(
      { entrega: ENTREGA_VALIDA, pagamento: "cartao" } as Parameters<typeof finalizarCompra.invoke>[0],
      contextoComToken(),
    );
    assert.ok("aguardandoConfirmacao" in semConfirmado);
    assert.equal(semConfirmado.aguardandoConfirmacao, true);

    assert.equal(
      chamadas.filter((c) => c.metodo === "POST" && c.url === "/api/checkout").length,
      0,
      "POST /api/checkout nunca pode ser chamado sem confirmado=true",
    );
    assert.equal(sacolaServidor.length, 1, "sacola não deve ser limpa antes da confirmação");
  });

  test("finalizar_compra com confirmado=true chama POST /api/checkout (202) e limpa a sacola", async () => {
    sacolaServidor = [{ produtoId: "pijama-margaridas-da-noite", tamanho: "G", quantidade: 2 }];

    const resultado = await finalizarCompra.invoke(
      { entrega: ENTREGA_VALIDA, pagamento: "cartao", confirmado: true },
      contextoComToken(),
    );

    assert.deepEqual(resultado, {
      pedidoId: PEDIDO_ID,
      status: "RECEBIDO",
      total: 239.8,
    });

    const postsCheckout = chamadas.filter((c) => c.metodo === "POST" && c.url === "/api/checkout");
    assert.equal(postsCheckout.length, 1);
    assert.equal(postsCheckout[0].autorizacao, `Bearer ${TOKEN}`);
    assert.deepEqual(postsCheckout[0].corpo, {
      itens: [{ produtoId: "pijama-margaridas-da-noite", tamanho: "G", quantidade: 2 }],
      entrega: ENTREGA_VALIDA,
      pagamento: "cartao",
    });

    const putsCart = chamadas.filter((c) => c.metodo === "PUT" && c.url === "/api/cart");
    assert.equal(putsCart.length, 1);
    assert.deepEqual(putsCart[0].corpo, { itens: [] });
    assert.deepEqual(sacolaServidor, []);
  });

  test("finalizar_compra não tenta retry automático se POST /api/checkout falhar", async () => {
    sacolaServidor = [{ produtoId: "camisola-limonada", tamanho: "M", quantidade: 1 }];
    statusCheckout = 503;

    await assert.rejects(
      () => finalizarCompra.invoke({ entrega: ENTREGA_VALIDA, pagamento: "pix", confirmado: true }, contextoComToken()),
      (erro: unknown) => erro instanceof ErroLoja && erro.status === 503,
    );

    assert.equal(chamadas.filter((c) => c.metodo === "POST" && c.url === "/api/checkout").length, 1);
    assert.equal(sacolaServidor.length, 1, "sacola permanece intacta em caso de erro no checkout");
  });
});

describe("ferramentas de consulta de pedidos", () => {
  test("listar_pedidos chama GET /api/orders com token e devolve os pedidos", async () => {
    pedidosServidor[PEDIDO_ID] = {
      pedidoId: PEDIDO_ID,
      status: "CONFIRMADO",
      total: 159.8,
      pagamento: "pix",
      criadoEm: "2026-12-30T14:10:00.000Z",
    };

    const resultado = await listarPedidos.invoke({}, contextoComToken());

    assert.equal(resultado.pedidos.length, 1);
    assert.equal(resultado.pedidos[0].pedidoId, PEDIDO_ID);
    assert.equal(resultado.pedidos[0].status, "CONFIRMADO");
    assert.equal(chamadas.find((c) => c.url === "/api/orders")?.autorizacao, `Bearer ${TOKEN}`);
  });

  test("consultar_pedido retorna os dados do pedido no cenário 200", async () => {
    pedidosServidor[PEDIDO_ID] = {
      pedidoId: PEDIDO_ID,
      status: "CONFIRMADO",
      total: 239.8,
      pagamento: "cartao",
      criadoEm: "2026-12-30T14:10:00.000Z",
      processadoEm: "2026-12-30T14:10:03.000Z",
      itens: [{ produtoId: "pijama-margaridas-da-noite", nome: "Pijama Margaridas da Noite", tamanho: "G", quantidade: 2, subtotal: 239.8 }],
    };

    const resultado = await consultarPedido.invoke({ pedidoId: PEDIDO_ID }, contextoComToken());

    assert.ok(!("erro" in resultado) && resultado.encontrado === true);
    assert.equal(resultado.pedidoId, PEDIDO_ID);
    assert.equal(resultado.status, "CONFIRMADO");
    assert.equal(resultado.total, 239.8);
  });

  test("consultar_pedido trata 404 como resposta amigável de processamento", async () => {
    const resultado = await consultarPedido.invoke({ pedidoId: PEDIDO_ID }, contextoComToken());

    assert.ok(!("erro" in resultado) && resultado.encontrado === false);
    assert.equal(resultado.pedidoId, PEDIDO_ID);
    assert.equal(resultado.status, "PROCESSANDO");
    assert.match(resultado.mensagem, /processamento/i);
  });

  test("consultar_pedido valida formato UUID antes de chamar a API", async () => {
    const resultado = await consultarPedido.invoke({ pedidoId: "nao-e-uuid" }, contextoComToken());

    assert.ok("erro" in resultado);
    assert.equal(chamadas.length, 0);
  });
});
