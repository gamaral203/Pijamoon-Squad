/**
 * Empacota o agente em dist/, a pasta que o CDK publica no AgentCore:
 *   app.js        → servidor + agente + dependências, num arquivo só
 *   package.json  → só para o Node tratar o app.js como módulo ES
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(AQUI, "dist");

fs.rmSync(DIST, { recursive: true, force: true });
await build({
  entryPoints: [path.join(AQUI, "src", "index.ts")],
  outfile: path.join(DIST, "app.js"),
  bundle: true,
  platform: "node",
  target: "node22", // a versão do Node no AgentCore
  format: "esm",
  // o código de backend/assistente usa as dependências instaladas aqui
  nodePaths: [path.join(AQUI, "node_modules")],
  // dependências antigas (CommonJS) ainda chamam require()
  banner: { js: 'import { createRequire as __criarRequire } from "node:module"; const require = __criarRequire(import.meta.url);' },
  logLevel: "warning",
});
fs.writeFileSync(path.join(DIST, "package.json"), '{ "type": "module" }\n');
// o AgentCore exige 644; sem isto valeria a umask de quem empacotou
for (const arquivo of fs.readdirSync(DIST)) fs.chmodSync(path.join(DIST, arquivo), 0o644);
