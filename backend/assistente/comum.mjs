/**
 * O que a consultora (index.mjs) e o agente de compras (agente/src) dividem:
 * a conferência da mensagem, o limite diário e a busca na Knowledge Base.
 */
import { BedrockAgentRuntimeClient, RetrieveCommand } from "@aws-sdk/client-bedrock-agent-runtime";
import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";

const agente = new BedrockAgentRuntimeClient({});
const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const LIMITE_DIARIO = Number(process.env.LIMITE_DIARIO ?? 300);
export const TAMANHO_MAXIMO_MENSAGEM = 500;
export const MENSAGENS_NO_HISTORICO = 6;
const TRECHOS = 6;

export const RESPOSTA_LIMITE =
  "Hoje eu já conversei bastante e preciso descansar um pouquinho. Volte amanhã, ou dê uma olhada na vitrine enquanto isso!";
export const RESPOSTA_ERRO = "Não consegui responder agora. Tente de novo em instantes.";

/**
 * Confere e limpa o que veio do site: mensagem de 1 a 500 caracteres e só as
 * últimas mensagens da conversa, alternando cliente e assistente. Devolve null
 * se a mensagem for inválida.
 */
export function lerEntrada(corpo) {
  let dados;
  try {
    dados = typeof corpo === "string" ? JSON.parse(corpo) : corpo;
  } catch {
    return null;
  }
  const mensagem = typeof dados?.mensagem === "string" ? dados.mensagem.trim() : "";
  if (!mensagem || mensagem.length > TAMANHO_MAXIMO_MENSAGEM) return null;

  const historico = (Array.isArray(dados.historico) ? dados.historico : [])
    .filter((m) => (m?.papel === "cliente" || m?.papel === "assistente") && typeof m.texto === "string" && m.texto.trim())
    .map((m) => ({ papel: m.papel, texto: m.texto.trim().slice(0, 1500) }))
    .slice(-MENSAGENS_NO_HISTORICO);
  // o Converse exige começar pelo usuário e alternar os papéis
  while (historico.length && historico[0].papel !== "cliente") historico.shift();
  const alternado = historico.filter((m, i) => i === 0 || m.papel !== historico[i - 1].papel);
  if (alternado.length && alternado.at(-1).papel === "cliente") alternado.pop();
  return { mensagem, historico: alternado };
}

/**
 * De onde veio o trecho: o link do produto (catalogo/<id>.md), uma lista da
 * loja (colecoes/, como os pijamas por clima) ou as políticas.
 */
export function fonteDoTrecho(uri, urlLoja = process.env.URL_LOJA) {
  const arquivo = String(uri ?? "").split("/").slice(3).join("/"); // tira "s3://bucket/"
  const produto = arquivo.match(/^catalogo\/([a-z0-9-]+)\.md$/);
  if (produto) return { tipo: "produto", id: produto[1], url: `${urlLoja}/produto/${produto[1]}.html` };
  const colecao = arquivo.match(/^colecoes\/([a-z0-9-]+)\.md$/);
  if (colecao) return { tipo: "colecao", id: colecao[1] };
  return { tipo: "politicas", id: arquivo || "desconhecido" };
}

/** Soma 1 no contador do dia, só se ainda estiver abaixo do limite (atômico). */
export async function reservarVagaDoDia() {
  const dia = new Date().toISOString().slice(0, 10);
  try {
    await dynamo.send(
      new UpdateCommand({
        TableName: process.env.TABELA_ASSISTENTE,
        Key: { PK: `CONTADOR#${dia}`, SK: "BEDROCK" },
        UpdateExpression: "ADD #total :um SET expiraEm = :expira",
        ConditionExpression: "attribute_not_exists(#total) OR #total < :limite",
        ExpressionAttributeNames: { "#total": "total" },
        ExpressionAttributeValues: { ":um": 1, ":limite": LIMITE_DIARIO, ":expira": Math.floor(Date.now() / 1000) + 3 * 24 * 3600 },
      }),
    );
    return true;
  } catch (erro) {
    if (erro instanceof ConditionalCheckFailedException || erro?.name === "ConditionalCheckFailedException") return false;
    throw erro;
  }
}

/** Busca na Knowledge Base com a mensagem atual e a anterior do cliente ("e no tamanho G?"). */
export async function buscarTrechos(mensagem, historico) {
  const anterior = [...historico].reverse().find((m) => m.papel === "cliente")?.texto ?? "";
  const consulta = `${anterior ? `${anterior}\n` : ""}${mensagem}`.slice(-1000);
  const { retrievalResults = [] } = await agente.send(
    new RetrieveCommand({
      knowledgeBaseId: process.env.ID_BASE,
      retrievalQuery: { text: consulta },
      retrievalConfiguration: { vectorSearchConfiguration: { numberOfResults: TRECHOS } },
    }),
  );
  return retrievalResults
    .filter((r) => r.content?.text)
    .map((r) => ({ texto: r.content.text, fonte: fonteDoTrecho(r.location?.s3Location?.uri), nota: r.score }));
}
