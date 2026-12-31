/**
 * Endereço pelo CEP, em dois serviços públicos e gratuitos: o ViaCEP e, se ele
 * falhar, a BrasilAPI. Só o CEP sai daqui, nada que identifique o cliente.
 */
import { tool } from "@strands-agents/sdk";
import { z } from "zod";

const TEMPO_LIMITE_MS = 4_000;
const UFS = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");

/** "44720000", "44.720-000" → "44720-000"; null se não tiver 8 números. */
export function formatarCep(cep: string): string | null {
  const numeros = cep.replace(/\D/g, "");
  return numeros.length === 8 ? `${numeros.slice(0, 5)}-${numeros.slice(5)}` : null;
}

export const ufValida = (estado: string) => UFS.includes(estado.trim().toUpperCase());

interface Endereco { cep: string; rua: string; bairro: string; cidade: string; estado: string }

async function lerJson(url: string): Promise<{ status: number; dados: Record<string, string> }> {
  const r = await fetch(url, { signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
  return { status: r.status, dados: (await r.json()) as Record<string, string> };
}

const jaBuscados = new Map<string, Endereco | null>();

/** null = o CEP não existe. Lança erro se nenhum serviço respondeu. "cep" já formatado. */
export async function buscarEndereco(cep: string): Promise<Endereco | null> {
  if (!jaBuscados.has(cep)) jaBuscados.set(cep, await buscarNosServicos(cep));
  return jaBuscados.get(cep)!;
}

/** Só para os testes. */
export const esquecerCeps = () => jaBuscados.clear();

async function buscarNosServicos(cep: string): Promise<Endereco | null> {
  const numeros = cep.replace(/\D/g, "");
  try {
    const { status, dados } = await lerJson(`https://viacep.com.br/ws/${numeros}/json/`);
    if (status === 200 && dados.erro) return null;
    if (status === 200 && dados.localidade) return { cep, rua: dados.logradouro ?? "", bairro: dados.bairro ?? "", cidade: dados.localidade, estado: dados.uf ?? "" };
  } catch {
    // fora do ar ou lento: tenta o outro
  }
  const { status, dados } = await lerJson(`https://brasilapi.com.br/api/cep/v1/${numeros}`);
  if (status === 404) return null;
  if (status !== 200 || !dados.city) throw new Error(`BrasilAPI respondeu ${status}`);
  return { cep, rua: dados.street ?? "", bairro: dados.neighborhood ?? "", cidade: dados.city, estado: dados.state ?? "" };
}

export const consultarCep = tool({
  name: "consultar_cep",
  description:
    "Completa o endereço pelo CEP (rua, bairro, cidade e estado). Use assim que o cliente informar o CEP, e de novo quando ele der mais dados. Preencha também tudo o que o cliente já disse na conversa (rua, número, complemento, bairro, pagamento): o campo 'faltam' devolve só o que ainda precisa ser pedido.",
  inputSchema: z.object({
    cep: z.string().min(1).max(20).describe("O CEP como o cliente escreveu."),
    numero: z.string().max(120).optional().describe("Número da casa, se o cliente já disse."),
    rua: z.string().max(120).optional().describe("Rua, se o cliente já disse."),
    complemento: z.string().max(120).optional().describe("Apartamento, bloco ou referência, se o cliente já disse."),
    bairro: z.string().max(120).optional().describe("Bairro, se o cliente já disse."),
    pagamento: z.enum(["cartao", "pix"]).optional().describe("Forma de pagamento, se o cliente já escolheu."),
  }),
  callback: async ({ cep, numero, rua, complemento, bairro, pagamento }) => {
    const formatado = formatarCep(cep);
    if (!formatado) return { erro: `CEP incompleto: "${cep}" tem ${cep.replace(/\D/g, "").length} números, e o CEP tem 8. Peça o CEP certo ao cliente.` };
    try {
      const endereco = await buscarEndereco(formatado);
      if (!endereco) return { erro: `O CEP ${formatado} não foi encontrado. Peça para o cliente conferir.` };
      // cidade pequena costuma ter um CEP só, sem rua nem bairro
      const entrega = { ...endereco, rua: endereco.rua || rua?.trim() || "", bairro: endereco.bairro || bairro?.trim() || "", numero: numero?.trim() ?? "", ...(complemento?.trim() ? { complemento: complemento.trim() } : {}) };
      const faltam = [
        ...(entrega.rua ? [] : ["rua"]),
        ...(entrega.numero ? [] : ["número"]),
        ...(entrega.bairro ? [] : ["bairro"]),
        ...(pagamento ? [] : ["pagamento (Pix ou cartão)"]),
      ];
      const proximoPasso = faltam.length
        ? "Diga o endereço encontrado e peça ao cliente só o que está em 'faltam'."
        : "Não falta nada: se o cliente está fechando a compra, chame finalizar_compra com confirmado false agora, sem perguntar mais nada.";
      return { ...entrega, ...(pagamento ? { pagamento } : {}), faltam, proximoPasso };
    } catch {
      return { erro: "A busca de CEP não respondeu. Peça rua, número, bairro, cidade e estado ao cliente." };
    }
  },
});
