/** Chat no modo agente, com as respostas simuladas de ts/agente-simulado.ts. */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { vigiarErros } from "./ajuda";

async function abrirChat(page: Page) {
  await page.goto("/index.html?agente=simulado");
  await page.locator(".assistente-botao").click();
}
async function mandar(page: Page, texto: string) {
  await page.locator("#assistenteCampo").fill(texto);
  await page.locator("#assistenteCampo").press("Enter");
}

test("escolhe o tamanho, confirma pelo botão e a compra é simulada", async ({ page }) => {
  const erros = vigiarErros(page);
  await abrirChat(page);
  await mandar(page, "quero um pijama");
  await expect(page.locator(".assistente-produto")).toHaveCount(3);
  await page.locator(".assistente-tamanhos button").first().click();
  await expect(page.locator(".assistente-msg-assistente").last()).toContainText("na sacola");
  await mandar(page, "fechar a compra");
  await page.getByRole("button", { name: "Confirmar compra" }).click();
  await expect(page.locator(".assistente-msg-assistente").last()).toContainText("Compra simulada confirmada");
  await expect(page.getByRole("button", { name: "Confirmar compra" })).toHaveCount(0);
  expect(erros).toEqual([]);
});

test("falha mostra o aviso, e Tentar de novo funciona", async ({ page }) => {
  await abrirChat(page);
  await mandar(page, "erro");
  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(page.locator(".assistente-produto")).toHaveCount(3);
});

/** Chega ao resumo da compra, com um item na sacola simulada. */
async function abrirResumo(page: Page) {
  await abrirChat(page);
  await mandar(page, "quero um pijama");
  await page.locator(".assistente-tamanhos button").first().click();
  await expect(page.locator(".assistente-msg-assistente").last()).toContainText("na sacola");
  await mandar(page, "fechar a compra");
  await expect(page.getByRole("button", { name: "Confirmar compra" })).toBeVisible();
}

/** Troca o simulado por um agente que nunca responde. */
const agenteMudo = (page: Page) =>
  page.evaluate(() => {
    (window as any).chamarAgenteSimulado = () => new Promise(() => {});
  });

test("Agora não cancela o resumo", async ({ page }) => {
  await abrirResumo(page);
  await page.getByRole("button", { name: "Agora não" }).click();
  await expect(page.locator(".assistente-confirmacao")).toContainText("não vale mais");
  await expect(page.getByRole("button", { name: "Confirmar compra" })).toHaveCount(0);
});

test("sim digitado não confirma a compra", async ({ page }) => {
  await abrirResumo(page);
  await mandar(page, "sim");
  await expect(page.locator(".assistente-confirmacao")).toContainText("não vale mais");
  await expect(page.getByText("Compra simulada confirmada")).toHaveCount(0);
});

test("sem resposta: avisa em 6 s e desiste em 30 s", async ({ page }) => {
  await page.clock.install();
  await abrirChat(page);
  await page.waitForFunction(() => "chamarAgenteSimulado" in window);
  await agenteMudo(page);
  await mandar(page, "quero um pijama");
  await page.clock.runFor(6000);
  await expect(page.locator(".assistente-digitando")).toContainText("Ainda estou nisso");
  await page.clock.runFor(24000);
  await expect(page.getByRole("button", { name: "Tentar de novo" })).toBeVisible();
});

test("confirmação sem resposta: avisa em 6 s e manda conferir Meus pedidos", async ({ page }) => {
  await page.clock.install();
  await abrirResumo(page);
  await agenteMudo(page);
  await page.getByRole("button", { name: "Confirmar compra" }).click();
  await page.clock.runFor(6000);
  await expect(page.locator(".assistente-confirmando")).toContainText("Ainda estou nisso");
  await page.clock.runFor(24000);
  await expect(page.locator(".assistente-confirmacao").getByRole("link", { name: "Meus pedidos" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Confirmar compra|Tentar de novo/ })).toHaveCount(0);
});

test("acessibilidade: cards e resumo sem violações graves", async ({ page }) => {
  await abrirResumo(page);
  const { violations } = await new AxeBuilder({ page }).include(".assistente-painel").analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
});
