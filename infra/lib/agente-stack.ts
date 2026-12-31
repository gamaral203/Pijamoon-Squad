import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib/core';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as agentcore from 'aws-cdk-lib/aws-bedrockagentcore';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import { funcaoNode } from './funcao';
import { PijamoonStack } from './pijamoon-stack';
import { apagarLogsNoDestroy } from './regras';
import { LIMITE_DIARIO_ASSISTENTE, MODELO_CHAT, URL_LOJA } from './servico-assistente';

/** O agente empacotado por "npm run build" em agente/. */
const PACOTE = path.join(__dirname, '..', '..', 'agente', 'dist');

/**
 * O mesmo modelo da consultora, pelo perfil que divide as chamadas entre três
 * regiões dos EUA: 50 por minuto, separadas das 25 que as consultoras (daqui e
 * do Desafio 2) usam. O preço por token é o mesmo.
 */
const PERFIL_DO_AGENTE = `us.${MODELO_CHAT}`;
const REGIOES_DO_PERFIL = ['us-east-1', 'us-east-2', 'us-west-2'];

export interface AgenteStackProps extends cdk.StackProps {
  readonly backend: PijamoonStack;
}

/**
 * O agente de compras no Amazon Bedrock AgentCore, para quem está logado.
 *
 *   site ──(ID token)──▶ API Gateway ─▶ Lambda ──(mesmo token)──▶ AgentCore Runtime
 *                                                                  └─▶ ferramentas ──(mesmo token)──▶ API da loja
 *
 * - O token é conferido na API e de novo no Runtime. O agente age só na conta
 *   do dono do token, com os mesmos direitos que ele tem no site.
 * - O visitante continua na consultora (POST /api/assistente), sem agente.
 * - Stack separada: se a conta barrar o AgentCore, a loja continua implantando.
 */
export class AgenteStack extends cdk.Stack {
  constructor(escopo: Construct, id: string, props: AgenteStackProps) {
    super(escopo, id, props);
    const { api, autenticacao, assistente } = props.backend;

    if (!fs.existsSync(path.join(PACOTE, 'app.js'))) {
      throw new Error('agente/dist não existe: rode "npm ci && npm run build" dentro de agente/.');
    }

    const runtime = new agentcore.Runtime(this, 'Runtime', {
      runtimeName: `${id.replace(/[^a-zA-Z0-9]/g, '_')}_compras`,
      description: 'Agente de compras da Pijamoon, para o cliente logado',
      agentRuntimeArtifact: agentcore.AgentRuntimeArtifact.fromCodeAsset({
        path: PACOTE,
        runtime: agentcore.AgentCoreRuntime.NODE_22,
        entrypoint: ['app.js'],
      }),
      // O site manda o ID token, que diz para quem foi emitido em "aud". O
      // usingCognito() do CDK confere "client_id", que só existe no access
      // token: todo cliente seria recusado.
      authorizerConfiguration: agentcore.RuntimeAuthorizerConfiguration.usingJWT(
        `https://cognito-idp.${this.region}.amazonaws.com/${autenticacao.userPool.userPoolId}/.well-known/openid-configuration`,
        undefined,
        [autenticacao.clienteSite.userPoolClientId],
      ),
      // sem isto o Runtime confere o token, mas não o entrega ao código
      requestHeaderConfiguration: { allowlistedHeaders: ['Authorization'] },
      // a sessão parada cobra memória: encerra logo depois da última mensagem
      lifecycleConfiguration: {
        idleRuntimeSessionTimeout: cdk.Duration.minutes(5),
        maxLifetime: cdk.Duration.hours(1),
      },
      environmentVariables: {
        URL_LOJA,
        ID_BASE: assistente.idBaseDeConhecimento,
        MODELO_CHAT: PERFIL_DO_AGENTE,
        TABELA_ASSISTENTE: assistente.tabela.tableName,
        LIMITE_DIARIO: String(LIMITE_DIARIO_ASSISTENTE),
      },
    });

    // Menor privilégio: buscar na base, chamar um modelo e somar no contador.
    // Sacola e pedidos ficam de fora: o agente só chega a eles pela API, com o
    // token do cliente.
    runtime.role.addToPrincipalPolicy(
      new iam.PolicyStatement({ actions: ['bedrock:Retrieve'], resources: [assistente.arnBaseDeConhecimento] }),
    );
    runtime.role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: [
          this.formatArn({ service: 'bedrock', resource: 'inference-profile', resourceName: PERFIL_DO_AGENTE }),
          ...REGIOES_DO_PERFIL.map((region) => this.formatArn({ service: 'bedrock', region, account: '', resource: 'foundation-model', resourceName: MODELO_CHAT })),
        ],
      }),
    );
    assistente.tabela.grant(runtime.role, 'dynamodb:UpdateItem');

    const ponte = funcaoNode(this, 'FuncaoPonte', {
      pasta: 'assistente-agente',
      descricao: 'Repassa a mensagem e o login do cliente ao agente (POST /api/assistente/agente)',
      timeout: cdk.Duration.seconds(30),
      ambiente: { ARN_AGENTE: runtime.agentRuntimeArn },
    });
    // HttpRoute, e não api.addRoutes: a rota nasce nesta stack, não na da loja
    new apigwv2.HttpRoute(this, 'RotaAgente', {
      httpApi: api,
      routeKey: apigwv2.HttpRouteKey.with('/api/assistente/agente', apigwv2.HttpMethod.POST),
      integration: new HttpLambdaIntegration('IntegracaoAgente', ponte),
      authorizer: autenticacao.authorizer,
    });

    apagarLogsNoDestroy(this);
    new cdk.CfnOutput(this, 'ArnAgente', { value: runtime.agentRuntimeArn });
  }
}
