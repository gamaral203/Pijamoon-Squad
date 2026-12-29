/**
 * Gera seguranca/limite-d3.json: a stack PijamoonD3Limite, com a política
 * "pijamoon-d3-limite". Ela é o TETO de permissões (permissions boundary) de
 * tudo o que o Desafio 3 implanta ou cria: pode usar a conta, menos o que é da
 * loja do Desafio 2. "Deny" sempre vence "Allow", então nem um papel com
 * administrador, criado por engano no Desafio 3, passa por cima dela.
 *
 *   node seguranca/gerar-limite.mjs
 *
 * Só o administrador da conta aplica esta stack: o deploy do Desafio 3 não
 * consegue alterar o próprio limite.
 */
import fs from "node:fs";

const REGIAO = "us-east-1";
const arn = (servico, recurso, regiao = REGIAO, conta = "${AWS::AccountId}") => ({ "Fn::Sub": `arn:aws:${servico}:${regiao}:${conta}:${recurso}` });
const PILHAS_D2 = ["PijamoonStack", "PijamoonSite"];
const porNome = (servico, prefixo = "", sufixo = "") => PILHAS_D2.map((p) => arn(servico, `${prefixo}${p}-*${sufixo}`));

const recursosDoDesafio2 = [
  ...porNome("lambda", "function:"),
  arn("lambda", "event-source-mapping:16dc3a46-739d-4420-bc12-39bac537ed87"),
  arn("lambda", "event-source-mapping:4095abc3-fffd-4348-8f34-5e34b3a1afcd"),
  arn("lambda", "layer:AssistenteCopiaDocumentosAwsCliLayer07A98A39:1"),
  arn("lambda", "layer:CopiaSiteAwsCliLayerAB0EB1F2:1"),
  arn("dynamodb", "table/PijamoonStack-*"),
  "arn:aws:s3:::pijamoonstack-*",
  "arn:aws:s3:::pijamoonsite-*",
  arn("s3vectors", "bucket/pijamoonstack-*"),
  arn("sqs", "PijamoonStack-*"),
  ...porNome("sns"),
  ...porNome("cloudwatch", "alarm:"),
  ...porNome("logs", "log-group:"),
  ...porNome("logs", "log-group:/aws/lambda/"),
  arn("events", "event-bus/PijamoonStack*"),
  arn("events", "rule/PijamoonStack*"),
  arn("apigateway", "/apis/gu3pxp1dn1", REGIAO, ""),
  arn("apigateway", "/apis/gu3pxp1dn1/*", REGIAO, ""),
  arn("cognito-idp", "userpool/us-east-1_1fc2iBncp"),
  arn("bedrock", "knowledge-base/VMAQQ6MUKF"),
  arn("cloudfront", "distribution/E3CPDK80LNQIF1", ""),
  arn("cloudfront", "origin-access-control/E1VNRVMXJ18C9D", ""),
  arn("cloudfront", "response-headers-policy/ce752dba-84b8-4c5b-8d0f-5baa60551d8c", ""),
  arn("cloudfront", "function/us-east-1PijamoonSite*", ""),
  arn("budgets", "budget/pijamoon-limite-mensal", ""),
  // o motor de deploy do Desafio 2 (cdk bootstrap padrão)
  { "Fn::Sub": "arn:aws:s3:::cdk-hnb659fds-*" },
  arn("ecr", "repository/cdk-hnb659fds-*"),
];

const papeisDoDesafio3 = [
  arn("iam", "role/PijamoonD3*", ""),
  arn("iam", "role/pijamoon-d3-*", ""),
  arn("iam", "role/cdk-pijad3-*", ""),
];

const Statement = [
  { Sid: "TetoLiberado", Effect: "Allow", Action: "*", Resource: "*" },
  { Sid: "NadaDoDesafio2", Effect: "Deny", Action: "*", Resource: recursosDoDesafio2 },
  {
    // Só a escrita: as stacks do Desafio 3 nasceram no motor padrão, e o
    // CloudFormation ainda LÊ o número da versão dele a cada deploy.
    Sid: "NaoAlteraVersaoDoMotorPadrao",
    Effect: "Deny",
    Action: ["ssm:Put*", "ssm:Delete*", "ssm:Label*", "ssm:Unlabel*", "ssm:Add*", "ssm:Remove*"],
    Resource: arn("ssm", "parameter/cdk-bootstrap/hnb659fds/*"),
  },
  {
    Sid: "SoAlteraStacksDoDesafio3",
    Effect: "Deny",
    Action: ["Create", "Update", "Delete", "Execute", "Set", "Rollback", "Continue", "Cancel", "Tag", "Untag"].map((a) => `cloudformation:${a}*`),
    NotResource: [arn("cloudformation", "stack/PijamoonD3Stack/*"), arn("cloudformation", "stack/PijamoonD3Site/*"), arn("cloudformation", "stack/PijamoonD3Agente/*")],
  },
  {
    // sem usuários, chaves, outros papéis nem o próprio limite
    Sid: "SoMexeEmPapeisDoDesafio3",
    Effect: "Deny",
    Action: ["iam:Add*", "iam:Attach*", "iam:Create*", "iam:Delete*", "iam:Detach*", "iam:PassRole", "iam:Put*", "iam:Remove*", "iam:Set*", "iam:Tag*", "iam:Untag*", "iam:Update*", "iam:Upload*", "sts:AssumeRole"],
    NotResource: [...papeisDoDesafio3, arn("iam", "role/aws-service-role/*", "")],
  },
  {
    Sid: "PapelNovoNasceComOLimite",
    Effect: "Deny",
    Action: ["iam:CreateRole", "iam:PutRolePermissionsBoundary", "iam:PutRolePolicy", "iam:AttachRolePolicy"],
    Resource: "*",
    Condition: { StringNotEquals: { "iam:PermissionsBoundary": { "Fn::Sub": "arn:aws:iam::${AWS::AccountId}:policy/pijamoon-d3-limite" } } },
  },
  { Sid: "NaoTiraOLimite", Effect: "Deny", Action: "iam:DeleteRolePermissionsBoundary", Resource: "*" },
  {
    // o motor de deploy do Desafio 3 também só muda pelas mãos do administrador
    Sid: "NaoMudaOProprioMotor",
    Effect: "Deny",
    Action: ["iam:Attach*", "iam:Delete*", "iam:Detach*", "iam:Put*", "iam:Update*"],
    Resource: arn("iam", "role/cdk-pijad3-*", ""),
  },
];

const modelo = {
  Description: "Pijamoon (Desafio 3): teto de permissoes que impede tocar no Desafio 2",
  Resources: {
    Limite: {
      Type: "AWS::IAM::ManagedPolicy",
      Properties: { ManagedPolicyName: "pijamoon-d3-limite", Description: "Teto do Desafio 3: nada do Desafio 2", PolicyDocument: { Version: "2012-10-17", Statement } },
    },
  },
};
fs.writeFileSync(new URL("./limite-d3.json", import.meta.url), JSON.stringify(modelo, null, 2) + "\n");
