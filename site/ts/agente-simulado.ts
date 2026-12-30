/*
 * agente-simulado.ts — respostas de mentira do agente de compras, para montar a
 * tela antes de o agente estar no ar. Só é carregado com ?agente=simulado.
 * Não mexe na sacola de verdade, não chama a AWS e não cobra nada.
 *
 * Os tipos abaixo são o CONTRATO proposto entre o chat e o agente. Quando o
 * agente real for ligado, ele precisa receber PedidoAgente e devolver
 * RespostaAgente.
 */
interface PedidoAgente {
  mensagem: string;
  historico: { papel: string; texto: string }[];
  /** Só vai quando o cliente clica no botão "Confirmar compra". */
  confirmacaoId?: string;
}

interface ConfirmacaoCompra {
  id: string;
  itens: { produtoId: string; nome: string; tamanho: string; quantidade: number; preco: number }[];
  total: number;
}

interface RespostaAgente {
  resposta: string;
  /** ids de produtos para mostrar como cards. */
  produtos?: string[];
  confirmacao?: ConfirmacaoCompra;
}

let jaFalhouNaSimulacao = false;

async function chamarAgenteSimulado(pedido: PedidoAgente): Promise<RespostaAgente> {
  const texto = pedido.mensagem.toLowerCase();
  const CHAVE = "pijamoon_sacola_simulada";
  const esperar = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  await esperar(texto.includes("demora") ? 9000 : 700);

  // "erro" falha uma vez, para dar para testar o botão "Tentar de novo"
  if (texto.includes("erro") && !jaFalhouNaSimulacao) {
    jaFalhouNaSimulacao = true;
    throw new Error("falha simulada");
  }

  if (pedido.historico.length === 0) sessionStorage.removeItem(CHAVE);
  const sacola: ConfirmacaoCompra["itens"] = JSON.parse(sessionStorage.getItem(CHAVE) ?? "[]");

  if (pedido.confirmacaoId) {
    sessionStorage.removeItem(CHAVE);
    return { resposta: "Compra simulada confirmada. Nada foi cobrado e nenhum pedido foi criado." };
  }

  const catalogo = await carregarProdutos();

  const tamanho = /no tamanho (\S+)$/.exec(texto)?.[1]?.toUpperCase();
  const escolhido = catalogo.find((p) => texto.includes(p.nome.toLowerCase()));
  if (tamanho && escolhido?.tamanhos?.includes(tamanho)) {
    sacola.push({ produtoId: escolhido.id, nome: escolhido.nome, tamanho, quantidade: 1, preco: escolhido.preco });
    sessionStorage.setItem(CHAVE, JSON.stringify(sacola));
    return { resposta: `Coloquei ${escolhido.nome}, tamanho ${tamanho}, na sacola. Quer ver mais ou fechar a compra?` };
  }

  if (/fechar|finalizar|comprar/.test(texto)) {
    if (sacola.length === 0) return { resposta: "Sua sacola está vazia. Escolha um tamanho em um dos pijamas primeiro." };
    return {
      resposta: "Confira os itens. A compra só é feita se você clicar em Confirmar compra.",
      confirmacao: {
        id: `sim-${Date.now()}`,
        itens: sacola,
        total: sacola.reduce((soma, i) => soma + Math.round(i.preco * 100) * i.quantidade, 0) / 100,
      },
    };
  }

  return {
    resposta: "Separei estes pijamas. Toque em um tamanho para colocar na sacola.",
    produtos: catalogo.slice(0, 3).map((p) => p.id),
  };
}
