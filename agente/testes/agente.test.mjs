/**
 * Sobe o pacote que vai para o AgentCore (dist/app.js) e fala com ele por HTTP,
 * como o Runtime faria. A AWS e a API da loja são um servidor falso, aqui mesmo.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const TOKEN = "cabecalho.token-secreto-da-ana.assinatura";
let falso, bedrockFalso, agente, base, chamadas, respostasDoModelo, limiteAtingido, statusDaSacola;
let logs = "";

const texto = (t) => ({ stopReason: "end_turn", output: { message: { role: "assistant", content: [{ text: t }] } } });
const usar = (name, input = {}) => ({ stopReason: "tool_use", output: { message: { role: "assistant", content: [{ toolUse: { toolUseId: "t1", name, input } }] } } });

before(async () => {
  const atender = async (req, res) => {
    let corpo = "";
    for await (const parte of req) corpo += parte;
    const chamada = { url: decodeURIComponent(req.url), metodo: req.method, autorizacao: req.headers.authorization, corpo };
    chamadas.push(chamada);
    const responder = (status, dados) => {
      res.writeHead(status, { "content-type": req.headers["x-amz-target"] ? "application/x-amz-json-1.0" : "application/json" });
      res.end(JSON.stringify(dados));
    };
    if (req.headers["x-amz-target"]) {
      chamada.url = "dynamodb";
      if (limiteAtingido) return responder(400, { __type: "com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException", message: "limite" });
      return responder(200, {});
    }
    if (chamada.url.endsWith("/retrieve")) {
      return responder(200, {
        retrievalResults: [{ content: { text: "Troca em até 30 dias" }, location: { type: "S3", s3Location: { uri: "s3://docs/politicas.md" } }, score: 0.7 }],
      });
    }
    if (chamada.url.endsWith("/converse")) return responder(200, { usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, metrics: { latencyMs: 1 }, ...respostasDoModelo.shift() });
    if (chamada.url.startsWith("/api/products/search")) return responder(200, { resultados: [{ id: "camisola-limonada" }] });
    if (chamada.url === "/api/products") return responder(200, [{ id: "camisola-limonada", nome: "Camisola Limonada", preco: 79.9, categoria: "camisola", tamanhos: ["M"], descricao: "Leve." }]);
    if (chamada.url === "/api/cart") return responder(statusDaSacola, statusDaSacola === 200 ? { itens: [{ produtoId: "camisola-limonada", tamanho: "M", quantidade: 1 }] } : {});
    return responder(404, {});
  };
  falso = http.createServer(atender).listen(0, "127.0.0.1");
  bedrockFalso = http2.createServer(atender).listen(0, "127.0.0.1"); // o SDK fala HTTP/2 com o Bedrock
  await Promise.all([once(falso, "listening"), once(bedrockFalso, "listening")]);
  const urlFalsa = `http://127.0.0.1:${falso.address().port}`;
  const urlHttp2 = `http://127.0.0.1:${bedrockFalso.address().port}`;

  const livre = http.createServer().listen(0, "127.0.0.1");
  await once(livre, "listening");
  const porta = livre.address().port;
  livre.close();
  await once(livre, "close");

  base = `http://127.0.0.1:${porta}`;
  agente = spawn(process.execPath, [fileURLToPath(new URL("../dist/app.js", import.meta.url))], {
    env: {
      PATH: process.env.PATH,
      PORTA: String(porta),
      AWS_REGION: "us-east-1",
      AWS_ACCESS_KEY_ID: "falsa",
      AWS_SECRET_ACCESS_KEY: "falsa",
      AWS_ENDPOINT_URL: urlFalsa,
      AWS_ENDPOINT_URL_BEDROCK_RUNTIME: urlHttp2,
      AWS_ENDPOINT_URL_BEDROCK_AGENT_RUNTIME: urlHttp2,
      ID_BASE: "BASE123456",
      MODELO_CHAT: "amazon.nova-pro-v1:0",
      TABELA_ASSISTENTE: "assistente",
      URL_LOJA: urlFalsa,
      LIMITE_DIARIO: "50",
    },
  });
  agente.stderr.on("data", (d) => (logs += d));
  agente.stdout.on("data", (d) => (logs += d));
  for (let i = 0; i < 100 && !logs.includes("na porta"); i++) await new Promise((ok) => setTimeout(ok, 100));
});

after(async () => {
  agente.kill();
  falso.closeAllConnections();
  falso.close();
  bedrockFalso.close();
});

beforeEach(() => {
  chamadas = [];
  respostasDoModelo = [];
  limiteAtingido = false;
  statusDaSacola = 200;
});

const invocar = (corpo, headers = { authorization: `Bearer ${TOKEN}` }) =>
  fetch(`${base}/invocations`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(corpo) });
const doModelo = () => chamadas.filter((c) => c.url.endsWith("/converse")).map((c) => JSON.parse(c.corpo));

test(
  "os arquivos do pacote saem com a permissão que o AgentCore exige (644)",
  { skip: process.platform === "win32" && "Windows (NTFS) não suporta bits de permissão POSIX (644)" },
  () => {
    const dist = fileURLToPath(new URL("../dist/", import.meta.url));
    for (const arquivo of fs.readdirSync(dist)) assert.equal((fs.statSync(dist + arquivo).mode & 0o777).toString(8), "644", arquivo);
  },
);

test("/ping responde Healthy", async () => {
  const r = await fetch(`${base}/ping`);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).status, "Healthy");
});

test("a ferramenta chama a loja com o token do cliente, e o modelo nunca vê o token", async () => {
  respostasDoModelo = [usar("ver_sacola"), texto("<thinking>vou contar</thinking>Você tem uma Camisola Limonada, tamanho M.")];
  const r = await invocar({ mensagem: "o que tem na minha sacola?", historico: [{ papel: "cliente", texto: "oi" }, { papel: "assistente", texto: "Oi, Ana!" }] });
  assert.equal(r.status, 200, logs);
  assert.deepEqual(await r.json(), {
    resposta: "Você tem uma Camisola Limonada, tamanho M.",
  });

  assert.equal(chamadas.find((c) => c.url === "/api/cart").autorizacao, `Bearer ${TOKEN}`);
  const [primeira, segunda] = doModelo();
  assert.match(primeira.system[0].text, /virtual shopping assistant for Pijamoon/);
  assert.equal(primeira.messages[0].content[0].text, "oi");
  assert.equal(primeira.messages.at(-1).content[0].text, "o que tem na minha sacola?");
  assert.match(JSON.stringify(segunda.messages.at(-1)), /camisola-limonada/); // o resultado da ferramenta voltou ao modelo
  assert.ok(!JSON.stringify(doModelo()).includes("token-secreto"));
  assert.ok(!logs.includes("token-secreto"));
});

test("busca produto e política: o que a loja e a base devolvem chega ao modelo", async () => {
  respostasDoModelo = [usar("buscar_produtos", { pedido: "fresquinho" }), usar("consultar_politicas", { pergunta: "posso trocar?" }), texto("Pode, em até 30 dias.")];
  assert.equal((await invocar({ mensagem: "quero algo fresquinho, e dá para trocar?" })).status, 200, logs);
  const [, comProduto, comPolitica] = doModelo();
  assert.match(JSON.stringify(comProduto.messages.at(-1)), /Camisola Limonada/);
  assert.match(JSON.stringify(comPolitica.messages.at(-1)), /Troca em até 30 dias/);
  // o token só vai para as rotas com login
  assert.ok(chamadas.filter((c) => c.url.startsWith("/api/products")).every((c) => !c.autorizacao));
});

test("erro da loja vira resposta do agente, sem repetir a chamada", async () => {
  statusDaSacola = 500;
  respostasDoModelo = [usar("ver_sacola"), texto("Não consegui ver sua sacola agora.")];
  const r = await invocar({ mensagem: "minha sacola" });
  assert.equal((await r.json()).resposta, "Não consegui ver sua sacola agora.");
  assert.equal(chamadas.filter((c) => c.url === "/api/cart").length, 1);
});

test("modelo preso chamando ferramentas para no limite de voltas", async () => {
  respostasDoModelo = Array.from({ length: 30 }, () => usar("ver_sacola"));
  const r = await invocar({ mensagem: "minha sacola" });
  assert.equal(r.status, 500);
  assert.equal(doModelo().length, 6);
});

test("limite diário atingido: avisa e não chama o modelo", async () => {
  limiteAtingido = true;
  const corpo = await (await invocar({ mensagem: "oi" })).json();
  assert.equal(corpo.limite, true);
  assert.equal(doModelo().length, 0);
});

test("sem token (401), mensagem inválida (400) e corpo gigante (400): nada é chamado", async () => {
  assert.equal((await invocar({ mensagem: "oi" }, {})).status, 401);
  assert.equal((await invocar({ mensagem: " " })).status, 400);
  assert.equal((await invocar({ mensagem: "x".repeat(70_000) })).status, 400);
  assert.equal(chamadas.length, 0);
});
