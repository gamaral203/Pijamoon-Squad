/** Chat da consultora virtual: a API é simulada (page.route); a de verdade usa o Bedrock. */
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { vigiarErros, abrirVitrine } from "./ajuda";
import loja from "../../infra/dados/loja.json" with { type: "json" };

const URL_LOJA = loja.url;

const RESPOSTA = `Sugiro a Camisola Limonada, R$ 79,90: ${URL_LOJA}/produto/camisola-limonada.html`;

test.describe("Consultora virtual", () => {
  test("abre, manda a pergunta com o histórico e mostra a resposta com link do produto", async ({ page }) => {
    const erros = vigiarErros(page);
    const pedidos: { mensagem: string; historico: unknown[] }[] = [];
    await page.route("**/api/assistente", async (rota) => {
      pedidos.push(rota.request().postDataJSON());
      await rota.fulfill({ json: { resposta: RESPOSTA, fontes: [] } });
    });
    await abrirVitrine(page);

    const botao = page.locator(".assistente-botao");
    await botao.click();
    await expect(botao).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".assistente-msg-assistente").first()).toContainText("consultora virtual");

    await page.locator("#assistenteCampo").fill("quero um pijama fresquinho");
    await page.locator("#assistenteCampo").press("Enter");
    const resposta = page.locator(".assistente-msg-assistente").last();
    await expect(resposta).toContainText("Camisola Limonada, R$ 79,90");
    await expect(resposta.locator("a")).toHaveAttribute("href", /\/produto\/camisola-limonada\.html$/);
    expect(pedidos[0]).toEqual({ mensagem: "quero um pijama fresquinho", historico: [] });

    // segunda pergunta leva a conversa junto
    await page.locator("#assistenteCampo").fill("e no tamanho G?");
    await page.locator("#assistenteCampo").press("Enter");
    await expect(page.locator(".assistente-msg-cliente")).toHaveCount(2);
    expect(pedidos[1].historico).toEqual([
      { papel: "cliente", texto: "quero um pijama fresquinho" },
      { papel: "assistente", texto: RESPOSTA },
    ]);
    expect(erros).toEqual([]);
  });

  test("a sugestão pronta manda a pergunta, e a conversa continua ao trocar de página", async ({ page }) => {
    await page.route("**/api/assistente", (rota) => rota.fulfill({ json: { resposta: "Frete grátis a partir de R$ 150,00.", fontes: [] } }));
    await abrirVitrine(page);
    await page.locator(".assistente-botao").click();
    await page.locator(".assistente-sugestoes .chip", { hasText: "Qual o frete?" }).click();
    await expect(page.locator(".assistente-msg-assistente").last()).toHaveText("Frete grátis a partir de R$ 150,00.");

    await page.goto("/carrinho/index.html");
    await page.locator(".assistente-botao").click();
    await expect(page.locator(".assistente-msg-cliente")).toHaveText("Qual o frete?");
  });

  test("HTML na resposta do modelo aparece como texto, nunca vira código", async ({ page }) => {
    const ataque = '<img src=x onerror="window.invadido=1"> <a href="https://golpe.exemplo">clique</a>';
    await page.route("**/api/assistente", (rota) =>
      rota.fulfill({ json: { resposta: `${ataque} https://golpe.exemplo/pix`, fontes: [] } }),
    );
    await abrirVitrine(page);
    await page.locator(".assistente-botao").click();
    await page.locator("#assistenteCampo").fill("oi");
    await page.locator("#assistenteCampo").press("Enter");
    const resposta = page.locator(".assistente-msg-assistente").last();
    await expect(resposta).toContainText("<img src=x");
    await expect(resposta.locator("img, a")).toHaveCount(0); // link de fora da loja não vira link
    expect(await page.evaluate(() => (window as unknown as { invadido?: number }).invadido)).toBeUndefined();
  });

  test("link em Markdown vira link com o nome do produto; link de fora da loja fica como texto", async ({ page }) => {
    await page.route("**/api/assistente", (rota) =>
      rota.fulfill({
        json: {
          resposta: `Veja a [Camisola Limonada](${URL_LOJA}/produto/camisola-limonada.html). Ou [este site](https://golpe.exemplo).`,
          fontes: [],
        },
      }),
    );
    await abrirVitrine(page);
    await page.locator(".assistente-botao").click();
    await page.locator("#assistenteCampo").fill("oi");
    await page.locator("#assistenteCampo").press("Enter");
    const resposta = page.locator(".assistente-msg-assistente").last();
    await expect(resposta.locator("a")).toHaveCount(1);
    await expect(resposta.locator("a")).toHaveText("Camisola Limonada");
    await expect(resposta).toContainText("Veja a Camisola Limonada. Ou este site (https://golpe.exemplo).");
  });

  test("limite de requisições e falha de rede viram mensagens amigáveis", async ({ page }) => {
    let vez = 0;
    await page.route("**/api/assistente", (rota) => (vez++ === 0 ? rota.fulfill({ status: 429, json: {} }) : rota.abort()));
    await abrirVitrine(page);
    await page.locator(".assistente-botao").click();
    await page.locator("#assistenteCampo").fill("oi");
    await page.locator("#assistenteCampo").press("Enter");
    await expect(page.locator(".assistente-msg-assistente").last()).toContainText("Muitas mensagens seguidas");
    await page.locator("#assistenteCampo").fill("oi de novo");
    await page.locator("#assistenteCampo").press("Enter");
    await expect(page.locator(".assistente-msg-assistente").last()).toContainText("Sem conexão");
  });

  test("Esc fecha o chat e devolve o foco ao botão; o painel aberto passa no axe", async ({ page }) => {
    await abrirVitrine(page);
    await page.locator(".assistente-botao").click();
    const { violations } = await new AxeBuilder({ page }).include(".assistente").withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.locator("#assistentePainel")).toBeHidden();
    await expect(page.locator(".assistente-botao")).toBeFocused();
  });
});

test.describe("Consultora virtual: fotos dos pijamas citados", () => {
  test("a resposta que cita pijamas mostra foto, nome e preço; id que não existe é ignorado", async ({ page }) => {
    const erros = vigiarErros(page);
    const resposta =
      `Opções até R$ 90: [Pijama Poá dos Sonhos](${URL_LOJA}/produto/pijama-poa-dos-sonhos.html), ` +
      `[Camisola Limonada](${URL_LOJA}/produto/camisola-limonada.html) e ` +
      `[um que não existe](${URL_LOJA}/produto/pijama-inventado.html). ` +
      `De novo o Poá: ${URL_LOJA}/produto/pijama-poa-dos-sonhos.html`;
    await page.route("**/api/assistente", (rota) => rota.fulfill({ json: { resposta, fontes: [] } }));
    await abrirVitrine(page);

    await page.locator(".assistente-botao").click();
    await page.locator("#assistenteCampo").fill("presente até 90 reais");
    await page.locator("#assistenteCampo").press("Enter");

    const cards = page.locator(".assistente-produto");
    await expect(cards).toHaveCount(2); // sem repetir e sem o inventado
    await expect(cards.nth(0)).toContainText("Pijama Poá dos Sonhos");
    await expect(cards.nth(0)).toContainText("R$ 89,90");
    await expect(cards.nth(0)).toHaveAttribute("href", "/produto/pijama-poa-dos-sonhos.html");
    // a miniatura nítida, e não a foto grande de 900×1350
    await expect(cards.nth(1).locator("img")).toHaveAttribute("src", /^\/img\/produtos\/mini\/.+\.jpg$/);
    await expect.poll(() => cards.nth(1).locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(240);

    // a conversa salva redesenha os cards ao trocar de página
    await page.goto("/como-fiz/index.html");
    await page.locator(".assistente-botao").click();
    await expect(page.locator(".assistente-produto")).toHaveCount(2);
    expect(erros).toEqual([]);
  });
});

test.describe("Consultora virtual: cada pessoa vê só a própria conversa", () => {
  /** Um ID token falso (o site só lê o conteúdo; quem confere a assinatura é a API). */
  const tokenDe = (email: string) => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    return `${b64({ alg: "none" })}.${b64({ email, name: email.split("@")[0], exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
  };

  /** Deixa a página "logada" como esta conta: perfil no navegador e a sessão que devolve o token. */
  async function logarComo(page: import("@playwright/test").Page, email: string) {
    await page.evaluate((e) => localStorage.setItem("pijamoon_perfil", JSON.stringify({ nome: e.split("@")[0], email: e })), email);
    await page.unroute("**/api/sessao/renovar");
    await page.route("**/api/sessao/renovar", (rota) => rota.fulfill({ json: { idToken: tokenDe(email) } }));
  }

  async function perguntar(page: import("@playwright/test").Page, texto: string) {
    await page.locator("#assistenteCampo").fill(texto);
    await page.locator("#assistenteCampo").press("Enter");
    await expect(page.locator(".assistente-msg-assistente").last()).not.toHaveText(/^(Procurando no catálogo|Um instante)…$/);
  }

  test.beforeEach(async ({ page }) => {
    await page.route("**/api/assistente", (rota) => rota.fulfill({ json: { resposta: "Resposta da consultora.", fontes: [] } }));
    await page.route("**/api/cart", (rota) => rota.fulfill({ json: { itens: [], atualizadoEm: null } }));
  });

  test("a conversa do visitante não aparece para quem entra na conta", async ({ page }) => {
    await page.route("**/api/assistente/conversa", (rota) => rota.fulfill({ json: { mensagens: [], atualizadoEm: null } }));
    await abrirVitrine(page);
    await page.locator(".assistente-botao").click();
    await perguntar(page, "pergunta do visitante");

    await logarComo(page, "ana@exemplo.com");
    await page.reload();
    await page.locator(".assistente-botao").click();
    await expect(page.locator(".assistente-msg-cliente")).toHaveCount(0);
  });

  test("ao sair da conta, a conversa some do navegador", async ({ page }) => {
    await page.route("**/api/assistente/conversa", (rota) =>
      rota.fulfill({ json: { mensagens: [{ papel: "cliente", texto: "conversa da Ana" }, { papel: "assistente", texto: "Oi, Ana!" }], atualizadoEm: "2026-12-22T10:00:00Z" } }),
    );
    await page.route("**/api/sessao", (rota) => rota.fulfill({ json: {} }));
    await abrirVitrine(page);
    await logarComo(page, "ana@exemplo.com");
    await page.reload();
    await page.locator(".assistente-botao").click();
    await expect(page.locator(".assistente-msg-cliente")).toHaveText("conversa da Ana");

    await page.evaluate(() => (window as unknown as { sairUsuario: () => void }).sairUsuario());
    expect(await page.evaluate(() => sessionStorage.getItem("pijamoon_conversa"))).toBeNull();
    await page.unroute("**/api/assistente/conversa");
    await page.reload();
    await page.locator(".assistente-botao").click();
    await expect(page.locator(".assistente-msg-cliente")).toHaveCount(0);
  });

  test("trocou de conta na mesma aba: a conversa da conta anterior não aparece", async ({ page }) => {
    await page.route("**/api/assistente/conversa", (rota) => rota.fulfill({ status: 503, json: {} })); // servidor fora: só a cópia da aba
    await abrirVitrine(page);
    await logarComo(page, "ana@exemplo.com");
    await page.reload();
    await page.locator(".assistente-botao").click();
    await perguntar(page, "pergunta da Ana");

    await logarComo(page, "bruno@exemplo.com");
    await page.reload();
    await page.locator(".assistente-botao").click();
    await expect(page.locator(".assistente-msg-cliente")).toHaveCount(0);
  });

  test("logado: a conversa vem da conta e é guardada nela a cada resposta, com o token", async ({ page }) => {
    const gravadas: { mensagens: unknown[]; autorizacao?: string }[] = [];
    await page.route("**/api/assistente/conversa", async (rota) => {
      if (rota.request().method() === "PUT") {
        gravadas.push({ ...rota.request().postDataJSON(), autorizacao: rota.request().headers()["authorization"] });
        return rota.fulfill({ json: {} });
      }
      return rota.fulfill({ json: { mensagens: [{ papel: "cliente", texto: "pergunta de outro aparelho" }, { papel: "assistente", texto: "resposta guardada" }], atualizadoEm: "2026-12-22T10:00:00Z" } });
    });
    await abrirVitrine(page);
    await logarComo(page, "ana@exemplo.com");
    await page.reload();
    await page.locator(".assistente-botao").click();
    await expect(page.locator(".assistente-msg-cliente")).toHaveText("pergunta de outro aparelho");

    await perguntar(page, "e no tamanho G?");
    await expect.poll(() => gravadas.length).toBe(1);
    expect(gravadas[0].autorizacao).toMatch(/^Bearer .+\..+\./);
    expect(gravadas[0].mensagens).toEqual([
      { papel: "cliente", texto: "pergunta de outro aparelho" },
      { papel: "assistente", texto: "resposta guardada" },
      { papel: "cliente", texto: "e no tamanho G?" },
      { papel: "assistente", texto: "Resposta da consultora." },
    ]);
  });

  test.describe("com o agente ligado", () => {
    test.beforeEach(async ({ page }) => {
      await page.route("**/js/config.js", (rota) =>
        rota.fulfill({
          contentType: "application/javascript",
          body: 'window.PIJAMOON_CONFIG = { regiao: "us-east-1", idClienteCognito: "cliente-de-teste", idUserPool: "us-east-1_Teste", agente: true };',
        }),
      );
      await page.route("**/api/assistente/conversa", (rota) => rota.fulfill({ json: { mensagens: [], atualizadoEm: null } }));
      await abrirVitrine(page);
    });

    test("logado fala com o agente, com o token", async ({ page }) => {
      const autorizacoes: (string | undefined)[] = [];
      await page.route("**/api/assistente/agente", (rota) => {
        if (rota.request().postData() === '{"aquecer":true}') return rota.fulfill({ json: { resposta: "" } });
        autorizacoes.push(rota.request().headers()["authorization"]);
        return rota.fulfill({ json: { resposta: "Sua sacola tem 1 pijama.", fontes: [] } });
      });
      await logarComo(page, "ana@exemplo.com");
      await page.reload();
      await page.locator(".assistente-botao").click();
      await perguntar(page, "o que tem na minha sacola?");
      await expect(page.locator(".assistente-msg-assistente").last()).toHaveText("Sua sacola tem 1 pijama.");
      expect(autorizacoes).toHaveLength(1);
      const claims = JSON.parse(Buffer.from(autorizacoes[0]!.split(".")[1], "base64url").toString());
      expect(claims.email).toBe("ana@exemplo.com");
    });

    test("Pix simulado: QR Code que a câmera lê, e o botão marca como pago uma vez", async ({ page }) => {
      const erros = vigiarErros(page);
      const mensagens: string[] = [];
      await page.route("**/api/assistente/agente", (rota) => {
        const { mensagem } = rota.request().postDataJSON();
        if (mensagem) mensagens.push(mensagem);
        const resposta = !mensagem ? "" : mensagem === "Já paguei" ? "Pagamento recebido (simulação). Compra feita!\n\n**Número do pedido:** 3f2b8c1e" : "Pix gerado!\n\n**Código:** PIX-SIMULADO-1A2B3C4D";
        return rota.fulfill({ json: { resposta } });
      });
      await logarComo(page, "ana@exemplo.com");
      await page.reload();
      await page.locator(".assistente-botao").click();
      await perguntar(page, "sim");
      const qr = page.locator(".assistente-pix-qr svg");
      await expect(qr).toBeVisible();
      const { violations } = await new AxeBuilder({ page }).include(".assistente-painel").analyze();
      expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

      await page.getByRole("button", { name: "Já paguei" }).click();
      await expect(page.locator(".assistente-msg-assistente").last()).toContainText("Compra feita!");
      await expect(page.getByRole("button", { name: "Já paguei" })).toHaveCount(0);
      expect(mensagens).toEqual(["sim", "Já paguei"]);
      expect(erros).toEqual([]);
    });

    test("visitante continua na consultora sem agente", async ({ page }) => {
      await page.locator(".assistente-botao").click();
      await perguntar(page, "qual o frete?");
      await expect(page.locator(".assistente-msg-assistente").last()).toHaveText("Resposta da consultora.");
    });

    test("sessão vencida no meio da conversa: pede login e não deixa a conversa para o visitante", async ({ page }) => {
      await page.route("**/api/sessao", (rota) => rota.fulfill({ json: {} }));
      await logarComo(page, "ana@exemplo.com");
      // o primeiro token já está vencendo: a página abre logada, e a pergunta pede outro
      const claims = Buffer.from(JSON.stringify({ email: "ana@exemplo.com", exp: Math.floor(Date.now() / 1000) + 30 })).toString("base64url");
      let sessaoValida = true;
      await page.route("**/api/sessao/renovar", (rota) =>
        sessaoValida ? rota.fulfill({ json: { idToken: `x.${claims}.x` } }) : rota.fulfill({ status: 401, json: {} }),
      );
      await page.route("**/api/assistente/conversa", (rota) =>
        rota.fulfill({ json: { mensagens: [{ papel: "cliente", texto: "segredo da Ana" }, { papel: "assistente", texto: "Oi, Ana!" }], atualizadoEm: "2026-12-22T10:00:00Z" } }),
      );
      await page.reload();
      await page.locator(".assistente-botao").click();
      await expect(page.locator(".assistente-msg-cliente")).toHaveText("segredo da Ana");
      sessaoValida = false;
      await perguntar(page, "e na sacola?");
      await expect(page.locator(".assistente-msg-assistente").last()).toContainText("Entre de novo");
      expect((await page.evaluate(() => sessionStorage.getItem("pijamoon_conversa"))) ?? "").not.toContain("segredo da Ana");
      await expect(page.locator(".assistente-mensagens")).not.toContainText("segredo da Ana");
    });

    test("saiu da conta em outra aba enquanto o agente respondia: a resposta da conta é descartada", async ({ page, context }) => {
      let responder = () => {};
      const liberada = new Promise<void>((ok) => (responder = ok));
      await page.route("**/api/assistente/agente", async (rota) => {
        if (rota.request().postData() === '{"aquecer":true}') return rota.fulfill({ json: { resposta: "" } });
        await liberada;
        await rota.fulfill({ json: { resposta: "Ana, sua sacola tem 1 pijama.", fontes: [] } });
      });
      await logarComo(page, "ana@exemplo.com");
      await page.reload();
      await page.locator(".assistente-botao").click();
      const chegou = page.waitForRequest((r) => r.url().endsWith("/api/assistente/agente") && !!r.postData()?.includes("segredo da Ana"));
      // sem o perguntar(): ele espera a resposta, que aqui só sai depois
      await page.locator("#assistenteCampo").fill("segredo da Ana");
      await page.locator("#assistenteCampo").press("Enter");
      await chegou;

      const outraAba = await context.newPage();
      await outraAba.goto("/index.html");
      await outraAba.evaluate("sairUsuario()");
      responder();

      await expect(page.locator(".assistente-msg-assistente").last()).toContainText("Seu login mudou");
      const guardada = (await page.evaluate(() => sessionStorage.getItem("pijamoon_conversa"))) ?? "";
      expect(guardada).not.toContain("Ana");
      await expect(page.locator(".assistente-mensagens")).not.toContainText("Ana");
    });
  });
});
