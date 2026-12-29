import * as cdk from 'aws-cdk-lib/core';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

/** O repositório e a branch que podem implantar a loja. */
export const REPOSITORIO = {
  /**
   * Prefixo do "sub" do token do GitHub. Este repositório usa o formato
   * imutável (dono@id/repo@id), e não o simples (dono/repo): conferido com
   * `gh api repos/gamaral203/Pijamoon-Squad/actions/oidc/customization/sub`.
   */
  prefixoSub: 'repo:gamaral203@201172374/Pijamoon-Squad@1517179589',
  branch: 'main',
};

/**
 * O motor de deploy do Desafio 3 (`cdk bootstrap --qualifier pijad3`). Ele tem o
 * teto de permissões de seguranca/limite-d3.json: não toca no Desafio 2.
 */
const QUALIFICADOR_BOOTSTRAP = 'pijad3';

/**
 * Deploy pelo GitHub Actions, sem nenhuma chave da AWS guardada no GitHub.
 *
 *   GitHub Actions ──(token OIDC assinado pelo GitHub)──▶ AWS STS
 *        ◀──(credenciais temporárias, ~1 hora)── se o token for do repo e da branch certos
 *   GitHub Actions ──(cdk deploy)──▶ assume as roles do bootstrap ──▶ CloudFormation
 *
 * Esta stack é implantada uma vez, à mão: é ela que dá ao GitHub o direito
 * de implantar as outras. Por isso não entra no `cdk deploy --all` do workflow.
 */
export class CiCdStack extends cdk.Stack {
  public readonly roleDeploy: iam.Role;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // O "cartório" que a AWS consulta para conferir a assinatura dos tokens
    // do GitHub. Só pode existir um por conta, e a stack PijamoonCiCd (Desafio 2)
    // já o criou: aqui ele é só referenciado. Se aquela stack for removida, o
    // provedor sai junto e precisa ser criado de novo.
    const arnProvedorGitHub = `arn:${this.partition}:iam::${this.account}:oidc-provider/token.actions.githubusercontent.com`;

    // A trust policy é a regra de quem pode "vestir" a role: só um token
    // emitido para a AWS (aud) pelo workflow da branch main deste repositório
    // (sub). StringEquals, e não StringLike: nada de curingas, nem outra
    // branch, nem pull request, nem fork.
    this.roleDeploy = new iam.Role(this, 'RoleDeployGitHub', {
      roleName: 'pijamoon-d3-github-deploy',
      description: 'Assumida pelo GitHub Actions (OIDC) para rodar o cdk deploy da Pijamoon',
      maxSessionDuration: cdk.Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(arnProvedorGitHub, {
        StringEquals: {
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
          'token.actions.githubusercontent.com:sub': `${REPOSITORIO.prefixoSub}:ref:refs/heads/${REPOSITORIO.branch}`,
        },
      }),
    });

    // Menor privilégio: a role não pode criar nada sozinha. Ela só pode
    // assumir as roles que o `cdk bootstrap` já criou (deploy, publicação de
    // arquivos e consulta), e são elas que falam com o CloudFormation.
    this.roleDeploy.addToPolicy(
      new iam.PolicyStatement({
        actions: ['sts:AssumeRole'],
        resources: [`arn:${this.partition}:iam::${this.account}:role/cdk-${QUALIFICADOR_BOOTSTRAP}-*-${this.account}-${this.region}`],
      }),
    );

    new cdk.CfnOutput(this, 'ArnRoleDeploy', {
      value: this.roleDeploy.roleArn,
      description: 'Vai na variável AWS_ROLE_DEPLOY do repositório no GitHub',
    });
  }
}
