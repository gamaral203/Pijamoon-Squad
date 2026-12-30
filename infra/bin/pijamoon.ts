#!/usr/bin/env node
/**
 * Ponto de partida do CDK: aqui nasce o App e as stacks que ele contém.
 * É o equivalente à classe com o main() num projeto Spring Boot.
 *
 * O cdk.json manda o CDK rodar este arquivo. Cada `new ...Stack(app, ...)`
 * vira uma stack do CloudFormation na conta.
 */
import * as cdk from 'aws-cdk-lib/core';
import { PijamoonStack } from '../lib/pijamoon-stack';
import { SiteStack } from '../lib/site-stack';
import { AgenteStack } from '../lib/agente-stack';
import { aplicarTagsDeCusto } from '../lib/regras';
import { CiCdStack } from '../lib/cicd-stack';

/**
 * Prefixo das stacks do Desafio 3. A loja do Desafio 2 (PijamoonStack,
 * PijamoonSite...) vive na MESMA conta: o CloudFormation reconhece uma stack
 * pelo nome, então reusar um nome antigo alteraria aquela loja.
 */
const PREFIXO = 'PijamoonD3';

const app = new cdk.App();

const env = {
  // A conta vem das credenciais da CLI (--profile): as mesmas stacks sobem na
  // conta pessoal ou na conta do desafio sem mudar o código.
  account: process.env.CDK_DEFAULT_ACCOUNT,
  // A região fica fixa de propósito: a CLI local usa eu-west-1 como padrão.
  region: 'us-east-1',
};

// Tags de custo em todos os recursos de todas as stacks (ver lib/regras.ts).
aplicarTagsDeCusto(app);

// O e-mail dos alertas não fica no código (o repositório é público): ele
// vem no comando, com -c emailAlertas=voce@exemplo.com.
const emailAlertas: string | undefined = app.node.tryGetContext('emailAlertas');

// Back-end: catálogo (tabela, Lambda e API). Sobe em qualquer conta.
const backend = new PijamoonStack(app, `${PREFIXO}Stack`, {
  env,
  emailAlertas,
  description: 'Pijamoon: back-end serverless orientado a eventos (Desafio 3)',
});

// O agente de compras no AgentCore. Fora do deploy automático até o primeiro
// deploy à mão confirmar que a conta libera o serviço (ver o README).
new AgenteStack(app, `${PREFIXO}Agente`, {
  env,
  backend,
  description: 'Pijamoon (Desafio 3): agente de compras no Bedrock AgentCore',
});

// Hospedagem do site com CloudFront + S3 privado (OAC),
// com o disjuntor que tira o site do ar se o tráfego disparar.
new SiteStack(app, `${PREFIXO}Site`, {
  env,
  api: backend.api,
  idClienteCognito: backend.idClienteCognito,
  idUserPool: backend.idUserPool,
  emailAlertas,
  // true só depois de a PijamoonD3Agente estar no ar: o chat passa a usá-la
  agenteLigado: String(app.node.tryGetContext('agenteLigado')) === 'true',
  // false enquanto a SCP da academia bloquear o CloudFront (ver lib/site-stack.ts)
  cloudfrontLiberado: String(app.node.tryGetContext("cloudfrontLiberado")) === "true",
  description: 'Pijamoon (Desafio 3): hospedagem do site no CloudFront + S3, com disjuntor de tráfego',
});

// O alerta de custo (lib/custos-stack.ts) não entra aqui: o orçamento que já
// existe na conta (stack PijamoonCustos, do Desafio 2) soma o gasto da conta
// inteira, incluindo o desta loja.

// Deploy pelo GitHub Actions (OIDC). Implantada uma vez, à mão: é ela que dá
// ao GitHub o direito de implantar as outras stacks.
new CiCdStack(app, `${PREFIXO}CiCd`, {
  env,
  // Usa o motor padrão da conta (só o administrador): o deploy do Desafio 3
  // não pode mudar quem tem o direito de implantar.
  synthesizer: new cdk.DefaultStackSynthesizer({ qualifier: 'hnb659fds' }),
  description: 'Pijamoon (Desafio 3): role de deploy do GitHub Actions via OIDC',
});
