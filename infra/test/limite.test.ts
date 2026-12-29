// O Desafio 3 divide a conta com a loja do Desafio 2: estes testes garantem que
// ninguém tira, sem perceber, a tranca que separa os dois.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const INFRA = path.join(__dirname, '..');
const ler = (arquivo: string) => fs.readFileSync(path.join(INFRA, arquivo), 'utf-8');

test('as stacks usam o motor de deploy e o limite de permissões do Desafio 3', () => {
  const { context } = JSON.parse(ler('cdk.json'));
  expect(context['@aws-cdk/core:bootstrapQualifier']).toBe('pijad3');
  expect(context['@aws-cdk/core:permissionsBoundary']).toEqual({ name: 'pijamoon-d3-limite' });
});

test('nenhuma stack usa o nome de uma stack do Desafio 2', () => {
  const app = ler('bin/pijamoon.ts');
  expect(app).toContain("const PREFIXO = 'PijamoonD3';");
  expect(app).not.toMatch(/\(app, 'Pijamoon/);
});

test('o limite publicado é o que o gerador produz, e nega os recursos do Desafio 2', () => {
  const antes = ler('seguranca/limite-d3.json').replace(/\r\n/g, '\n');
  execFileSync(process.execPath, [path.join(INFRA, 'seguranca', 'gerar-limite.mjs')]);
  expect(ler('seguranca/limite-d3.json')).toBe(antes);

  const regras = JSON.parse(antes).Resources.Limite.Properties.PolicyDocument.Statement;
  const nega = regras.find((r: any) => r.Sid === 'NadaDoDesafio2');
  expect(nega).toMatchObject({ Effect: 'Deny', Action: '*' });
  for (const alvo of ['table/PijamoonStack-*', 'pijamoonsite-*', 'distribution/E3CPDK80LNQIF1', 'us-east-1_1fc2iBncp']) {
    expect(JSON.stringify(nega.Resource)).toContain(alvo);
  }
});
