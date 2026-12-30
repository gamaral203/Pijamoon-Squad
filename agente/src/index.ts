/** Ponto de entrada no AgentCore Runtime, que exige a porta 8080 (a variável PORTA é só dos testes). */
import { criarServidor } from "./servidor.js";

const porta = Number(process.env.PORTA ?? 8080);
criarServidor().listen(porta, "0.0.0.0", () => console.log(`Agente da Pijamoon na porta ${porta}`));
