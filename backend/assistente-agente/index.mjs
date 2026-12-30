/**
 * A ponte entre o chat e o agente de compras (POST /api/assistente/agente).
 *
 * Repassa a mensagem e o ID token do próprio cliente ao AgentCore Runtime. O
 * API Gateway já conferiu o token, e o Runtime confere de novo: é por ele que a
 * compra sai na conta certa. A Lambda não precisa de permissão da AWS para
 * isso, porque o Runtime aceita só o token. Quem valida a mensagem e conta o
 * limite do dia é o agente (agente/src).
 */
export const ERRO_LOGIN = "Seu login venceu. Entre de novo para continuar a conversa.";
// o agente pode ter agido antes da falha: não convida a repetir às cegas
export const ERRO_AGENTE = "Não consegui terminar a resposta. Confira sua sacola e seus pedidos antes de tentar de novo.";

/** Abaixo dos 30 s da Lambda e do API Gateway, para dar tempo de responder o erro. */
const TEMPO_LIMITE_MS = 27_000;

const resposta = (statusCode, corpo) => ({
  statusCode,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  body: JSON.stringify(corpo),
});

export async function handler(evento) {
  const token = /^(?:Bearer )?(\S+)$/i.exec(evento?.headers?.authorization ?? "")?.[1];
  const cliente = evento?.requestContext?.authorizer?.jwt?.claims?.sub;
  if (!token || !cliente) return resposta(401, { erro: ERRO_LOGIN });

  const url = `https://bedrock-agentcore.${process.env.AWS_REGION}.amazonaws.com/runtimes/${encodeURIComponent(process.env.ARN_AGENTE)}/invocations?qualifier=DEFAULT`;
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json",
        // uma sessão (microVM isolada) por cliente; o id precisa de 33 caracteres ou mais
        "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id": `pijamoon-cliente-${cliente}`,
      },
      body: evento.body ?? "",
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    if (r.status === 401 || r.status === 403) {
      console.error(`O AgentCore recusou o token: ${r.status}`);
      return resposta(401, { erro: ERRO_LOGIN });
    }
    if (r.status === 400) return resposta(400, { erro: "Mande uma mensagem de 1 a 500 caracteres." });
    if (!r.ok) throw new Error(`AgentCore respondeu ${r.status}`);
    const corpo = await r.json();
    if (typeof corpo?.resposta !== "string") throw new Error("Resposta do agente fora do formato");
    return resposta(200, corpo);
  } catch (erro) {
    console.error(`Agente falhou: ${erro.name}: ${erro.message}`);
    return resposta(502, { erro: ERRO_AGENTE });
  }
}
