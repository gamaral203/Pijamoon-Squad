// Testa o agente no AgentCore: a infraestrutura (Runtime, login, permissões) e
// a Lambda que repassa o token. O agente em si é testado em agente/testes.
import * as cdk from 'aws-cdk-lib/core';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AgenteStack } from '../lib/agente-stack';
import { PijamoonStack } from '../lib/pijamoon-stack';

process.env.AWS_REGION = 'us-east-1';
process.env.ARN_AGENTE = 'arn:aws:bedrock-agentcore:us-east-1:111122223333:runtime/agente-abc';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { handler } = require('../../backend/assistente-agente/index.mjs');

describe('Lambda: rota do agente', () => {
  const buscar = jest.fn();
  const fetchOriginal = global.fetch;
  beforeAll(() => {
    global.fetch = buscar;
  });
  afterAll(() => {
    global.fetch = fetchOriginal;
  });
  beforeEach(() => {
    buscar.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  const SUB = '0b1c2d3e-1111-2222-3333-444455556666';
  const evento = (extra = {}) => ({
    headers: { authorization: 'Bearer a.b.c' },
    requestContext: { authorizer: { jwt: { claims: { sub: SUB } } } },
    body: JSON.stringify({ mensagem: 'o que tem na minha sacola?' }),
    ...extra,
  });

  test('repassa o token do cliente, com uma sessão por cliente', async () => {
    buscar.mockResolvedValue(Response.json({ resposta: 'Uma camisola.', fontes: [] }));
    const r = await handler(evento());
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).resposta).toBe('Uma camisola.');

    const [url, opcoes] = buscar.mock.calls[0];
    expect(url).toBe(
      'https://bedrock-agentcore.us-east-1.amazonaws.com/runtimes/arn%3Aaws%3Abedrock-agentcore%3Aus-east-1%3A111122223333%3Aruntime%2Fagente-abc/invocations?qualifier=DEFAULT',
    );
    expect(opcoes.headers.Authorization).toBe('Bearer a.b.c');
    const sessao = opcoes.headers['X-Amzn-Bedrock-AgentCore-Runtime-Session-Id'];
    expect(sessao).toContain(SUB);
    expect(sessao.length).toBeGreaterThanOrEqual(33);
    expect(JSON.parse(opcoes.body)).toEqual({ mensagem: 'o que tem na minha sacola?' });
  });

  test('sem login confirmado pela API, nem chama o agente', async () => {
    expect((await handler(evento({ requestContext: {} }))).statusCode).toBe(401);
    expect((await handler(evento({ headers: {} }))).statusCode).toBe(401);
    expect(buscar).not.toHaveBeenCalled();
  });

  test.each([401, 403])('o Runtime recusou o token (%i): pede para entrar de novo', async (status) => {
    buscar.mockResolvedValue(new Response('{}', { status }));
    expect((await handler(evento())).statusCode).toBe(401);
  });

  test('mensagem recusada pelo agente volta como 400', async () => {
    buscar.mockResolvedValue(new Response('{}', { status: 400 }));
    expect((await handler(evento())).statusCode).toBe(400);
  });

  test('falha ou resposta estranha do agente: 502, sem tentar de novo', async () => {
    const falhas = [
      () => Promise.reject(new Error('tempo esgotado')),
      () => Promise.resolve(new Response('{}', { status: 500 })),
      () => Promise.resolve(Response.json({ outra: 'coisa' })),
    ];
    for (const falha of falhas) {
      buscar.mockReset().mockImplementation(falha);
      const r = await handler(evento());
      expect(r.statusCode).toBe(502);
      expect(JSON.parse(r.body).erro).toContain('Confira sua sacola');
      expect(buscar).toHaveBeenCalledTimes(1);
    }
  });
});

describe('Infra do agente', () => {
  const app = new cdk.App();
  const backend = new PijamoonStack(app, 'Loja');
  const template = Template.fromStack(new AgenteStack(app, 'Agente', { backend }));
  const loja = Template.fromStack(backend);

  test('tudo do agente fica na stack dele: a loja não depende do AgentCore', () => {
    loja.resourceCountIs('AWS::BedrockAgentCore::Runtime', 0);
    expect(JSON.stringify(loja.toJSON())).not.toContain('/api/assistente/agente');
    expect(backend.dependencies).toHaveLength(0);
  });

  test('o Runtime confere o ID token pelo "aud" e entrega o cabeçalho ao código', () => {
    template.resourceCountIs('AWS::BedrockAgentCore::Runtime', 1);
    template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
      AgentRuntimeArtifact: { CodeConfiguration: { Runtime: 'NODE_22', EntryPoint: ['app.js'] } },
      AuthorizerConfiguration: {
        CustomJWTAuthorizer: {
          AllowedAudience: [{ 'Fn::ImportValue': Match.stringLikeRegexp('ClienteSite') }],
          AllowedClients: Match.absent(), // só existe no access token: recusaria todo cliente
        },
      },
      RequestHeaderConfiguration: { RequestHeaderAllowlist: ['Authorization'] },
    });
  });

  test('a rota do agente exige login, e a aberta continua aberta', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: 'POST /api/assistente/agente', AuthorizationType: 'JWT' });
    const [aberta] = Object.values(loja.findResources('AWS::ApiGatewayV2::Route', { Properties: { RouteKey: 'POST /api/assistente' } }));
    expect(aberta.Properties.AuthorizationType ?? 'NONE').toBe('NONE');
  });

  test('a role do agente só busca, conversa e soma no contador: sacola e pedidos, só pela API', () => {
    const politicas = Object.entries(template.findResources('AWS::IAM::Policy')).filter(([id]) => id.startsWith('Runtime'));
    const regras = politicas.flatMap(([, p]) => p.Properties.PolicyDocument.Statement as any[]);
    const acoes = regras.flatMap((r) => [r.Action].flat());
    expect(acoes).toEqual(expect.arrayContaining(['bedrock:Retrieve', 'bedrock:InvokeModel', 'dynamodb:UpdateItem']));
    expect(acoes.filter((a) => a.startsWith('dynamodb:'))).toEqual(['dynamodb:UpdateItem']);
    expect(acoes.filter((a) => a.startsWith('bedrock:')).sort()).toEqual(['bedrock:InvokeModel', 'bedrock:Retrieve']);
    expect(acoes).not.toContain('*');
    // o perfil do modelo e o modelo nas três regiões para onde ele pode mandar a chamada
    const modelos = JSON.stringify(regras.find((r) => r.Action === 'bedrock:InvokeModel').Resource);
    expect(modelos).toContain('inference-profile/us.amazon.nova-pro-v1:0');
    expect(modelos.match(/foundation-model\/amazon\.nova-pro-v1:0/g)).toHaveLength(3);
  });
});
